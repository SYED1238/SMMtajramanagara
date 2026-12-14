import React, { useState, useEffect } from 'react';
import {
  MapPin,
  Bell,
  Sparkles,
  HelpCircle,
  Info,
  LogOut,
  ChevronRight,
  ChevronDown,
  ShoppingBag,
  Bike,
  Phone,
  MessageCircle,
  Plus,
  Flame,
  ShieldCheck,
  Lock,
  Heart,
  Gift,
  SunMedium,
  Leaf,
  Moon,
  Radio,
  RefreshCw,
  Trash2,
  Edit3,
  Home,
  Briefcase,
  Check,
} from 'lucide-react';
import { formatAddressTagLabel, formatShortAddressDisplay } from '../services/dataService';
import { getCustomerSession } from '../services/supabaseClient';
import {
  subscribeOrderWebPush,
  syncActivePushSubscriptionForOrder,
  getSystemNotificationPermission
} from '../../notificationService.js';
import { DishImage } from './DishImage';

function SettingToggleRow({ label, sub, enabled, onToggle }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 border-b last:border-b-0 border-[var(--taj-border)]">
      <div>
        <p className="text-[12px] font-bold text-[var(--taj-ink)]">{label}</p>
        <p className="text-[10.5px] text-[var(--taj-ink-muted)]">{sub}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        onClick={onToggle}
        className={`w-11 h-6 rounded-full p-0.5 transition cursor-pointer shrink-0 ${
          enabled ? 'bg-[var(--taj-pine)]' : 'bg-[#CBD5E1]'
        }`}
      >
        <span
          className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
            enabled ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

export function ProfilePage({
  items = [],
  isLoggedIn,
  authUser = null,
  onSignIn,
  onSignOut,
  onOpenDeleteAccount,
  userName,
  userPhone = '',
  onUpdateCustomerName,
  onUpdatePhone,
  activeAvatar,
  onOpenAvatarPicker,
  orders = [],
  favorites = [],
  onToggleFavorite,
  onQuickAdd,
  onOpenOrdersModal,
  onOpenTrackModal,
  onOpenOffers,
  selectedBranch,
  savedAddresses = [],
  selectedAddress = null,
  onSelectAddress,
  onOpenAddressModal,
  onEditAddressModal,
  onDeleteAddress,
  onSetDefaultAddress,
  settings,
  onUpdateSettings,
  theme,
  onSelectTheme,
  statusMode,
  openTime = '11:00 AM',
  closeTime = '11:30 PM',
  storeSettings = {},
  onRefreshStatus,
}) {
  const [openSection, setOpenSection] = useState(null);
  const [editingContact, setEditingContact] = useState(false);
  const [draftName, setDraftName] = useState(() => (userName && userName !== 'Guest' ? userName : ''));
  const [draftPhone, setDraftPhone] = useState(() => userPhone || '');

  const toggleSection = (key) => setOpenSection((prev) => (prev === key ? null : key));

  const favoriteItems = items.filter((i) => favorites.includes(i.id));
  const activeOrdersCount = orders.filter((o) => !['Delivered', 'Cancelled', 'Undelivered'].includes(o.status)).length;

  useEffect(() => {
    setDraftName(userName && userName !== 'Guest' ? userName : '');
  }, [userName]);

  useEffect(() => {
    setDraftPhone(userPhone || '');
  }, [userPhone]);

  const handleSaveContact = (e) => {
    e.preventDefault();
    if (draftName.trim().length >= 2) {
      onUpdateCustomerName?.(draftName.trim());
    }
    const digits = draftPhone.replace(/\D/g, '').slice(-10);
    if (digits.length === 10) {
      onUpdatePhone?.(digits);
    }
    setEditingContact(false);
  };

  const kitchenPhoneRaw = String(selectedBranch?.phone || storeSettings?.restaurantPhone || '+91 78297 42661').trim();
  const kitchenPhoneDigits = kitchenPhoneRaw.replace(/\D/g, '');
  const whatsappNumber = kitchenPhoneDigits.length === 10 ? `91${kitchenPhoneDigits}` : (kitchenPhoneDigits || '917829742661');
  const telHref = `tel:${kitchenPhoneRaw.replace(/\s+/g, '')}`;

  const firstDisplayName = userName && userName !== 'Guest' ? userName.split(' ')[0] : 'Guest';

  return (
    <div className="max-w-[1260px] mx-auto w-full px-3.5 md:px-6 pb-6 md:py-5 animate-pop-in">
      <h2 className="text-[20px] md:text-[24px] font-extrabold text-[var(--taj-ink)] mb-3 md:mb-5">
        Profile &amp; Settings
      </h2>

      <div className="space-y-4 md:space-y-0 md:grid md:grid-cols-12 md:gap-6 md:items-start">
        {/* LEFT COLUMN */}
        <div className="space-y-4 md:col-span-5">
          {/* 1. Profile Hero Card */}
          <div className="taj-profile-hero rounded-[24px] p-4 shadow-sm space-y-3.5">
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                onClick={onOpenAvatarPicker}
                title="Tap to change avatar"
                className="w-[68px] h-[68px] rounded-full border-[3px] border-white shadow-md flex items-center justify-center text-[34px] shrink-0 cursor-pointer hover:scale-105 transition"
                style={{ backgroundColor: activeAvatar?.bg || '#FBECE9' }}
              >
                {activeAvatar?.emoji || '👨‍🍳'}
              </button>

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <h3 className="text-[18px] font-extrabold text-[var(--taj-ink)] truncate">
                      {isLoggedIn ? `Hi, ${firstDisplayName}` : (firstDisplayName !== 'Guest' ? `Hi, ${firstDisplayName}` : 'SMM Taj Guest')}
                    </h3>
                    <span className="text-[18px]">👋</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingContact((v) => !v)}
                    aria-label="Edit contact info"
                    className="w-7 h-7 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink-muted)] hover:text-[var(--taj-pine)] cursor-pointer shrink-0"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {userPhone ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--taj-surface)] border border-[var(--taj-border)] text-[10px] font-bold text-[var(--taj-ink)]">
                      <Phone className="w-2.5 h-2.5 text-[var(--taj-coral)]" />
                      +91 {userPhone}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setEditingContact(true)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--taj-surface)] border border-dashed border-[var(--taj-border)] text-[10px] font-bold text-[var(--taj-coral)] cursor-pointer"
                    >
                      <Phone className="w-2.5 h-2.5" />
                      Add Mobile Number
                    </button>
                  )}
                  {authUser?.email && (
                    <span className="text-[10.5px] font-medium text-[var(--taj-ink-muted)] truncate">
                      {authUser.email}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {editingContact && (
              <form onSubmit={handleSaveContact} className="p-3 rounded-2xl bg-[var(--taj-surface)] border border-[var(--taj-border)] space-y-2 animate-pop-in">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="Your Full Name"
                    className="px-3 py-1.5 rounded-xl bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-semibold focus:outline-none"
                  />
                  <input
                    type="tel"
                    inputMode="numeric"
                    value={draftPhone}
                    onChange={(e) => setDraftPhone(e.target.value)}
                    placeholder="10-digit Mobile"
                    className="px-3 py-1.5 rounded-xl bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-semibold focus:outline-none"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingContact(false)}
                    className="px-3 py-1 rounded-full text-[11px] font-bold text-[var(--taj-ink-muted)] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-3.5 py-1 rounded-full bg-[var(--taj-pine)] text-white text-[11px] font-bold cursor-pointer"
                  >
                    Save Contact
                  </button>
                </div>
              </form>
            )}

            {!isLoggedIn && (
              <button
                type="button"
                onClick={onSignIn}
                className="w-full py-2.5 px-4 rounded-2xl bg-[var(--taj-surface)] hover:opacity-95 border border-[var(--taj-border)] shadow-sm flex items-center justify-center gap-2.5 text-[12.5px] font-extrabold text-[var(--taj-ink)] transition cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>Sync Orders &amp; Addresses with Google</span>
              </button>
            )}

            {/* Two Stat Pills */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={onOpenOrdersModal}
                className="bg-[var(--taj-surface)] border border-[var(--taj-border)] rounded-2xl p-2.5 flex items-center gap-2.5 hover:border-[var(--taj-pine)] transition text-left cursor-pointer"
              >
                <span className="text-[20px]">🛍️</span>
                <div>
                  <span className="text-[16px] font-black text-[var(--taj-ink)] block leading-none tabular-nums">
                    {orders.length}
                  </span>
                  <span className="text-[11px] font-bold text-[var(--taj-ink-muted)]">Orders</span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => toggleSection('saved')}
                className={`bg-[var(--taj-surface)] border rounded-2xl p-2.5 flex items-center gap-2.5 transition text-left cursor-pointer ${
                  openSection === 'saved'
                    ? 'border-[var(--taj-pine)] ring-1 ring-[var(--taj-pine)]/25'
                    : 'border-[var(--taj-border)] hover:border-[var(--taj-pine)]'
                }`}
              >
                <span className="text-[20px]">❤️</span>
                <div>
                  <span className="text-[16px] font-black text-[var(--taj-ink)] block leading-none tabular-nums">
                    {favoriteItems.length}
                  </span>
                  <span className="text-[11px] font-bold text-[var(--taj-ink-muted)]">Saved</span>
                </div>
              </button>
            </div>
          </div>

          {openSection === 'saved' && (
            <div className="taj-surface rounded-[20px] p-3.5 space-y-2.5 animate-pop-in">
              <div className="flex items-center justify-between">
                <h4 className="text-[12.5px] font-extrabold text-[var(--taj-ink)] flex items-center gap-1.5">
                  <Heart className="w-3.5 h-3.5 text-[var(--taj-coral)] fill-[var(--taj-coral)]" />
                  <span>Saved Favorite Dishes</span>
                </h4>
                <span className="text-[10.5px] font-bold text-[var(--taj-ink-muted)]">
                  {favoriteItems.length} saved
                </span>
              </div>
              {favoriteItems.length === 0 ? (
                <p className="text-[11.5px] text-[var(--taj-ink-muted)]">
                  Tap the heart icon on any dish to save it here.
                </p>
              ) : (
                <div className="space-y-2">
                  {favoriteItems.map((dish) => (
                    <div
                      key={dish.id}
                      className="p-2 rounded-xl bg-[var(--taj-bg)] flex items-center gap-2.5"
                    >
                      <div className="w-11 h-11 rounded-lg overflow-hidden shrink-0">
                        <DishImage
                          src={dish.image}
                          alt={dish.name}
                          tint={dish.tint}
                          iconClassName="w-4 h-4 text-[var(--taj-ink-muted)]/60"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-[11.5px] font-bold text-[var(--taj-ink)] truncate">
                          {dish.name}
                        </p>
                        <p className="text-[10.5px] font-extrabold text-[var(--taj-coral)] tabular-nums">
                          ₹{dish.price.toFixed(0)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(dish.id)}
                        className="text-[10px] font-bold text-[var(--taj-ink-muted)] hover:text-[#DC2626] px-1.5 cursor-pointer"
                      >
                        Remove
                      </button>
                      <button
                        type="button"
                        onClick={() => onQuickAdd(dish)}
                        disabled={dish.inStockNow === false}
                        className="w-7 h-7 rounded-full bg-[var(--taj-pine)] text-white flex items-center justify-center cursor-pointer disabled:opacity-40"
                      >
                        <Plus className="w-3.5 h-3.5 stroke-[2.6]" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 2. Quick Access Grid */}
          <div>
            <h4 className="text-[13px] font-extrabold text-[var(--taj-ink)] mb-2">
              Quick Access
            </h4>
            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={onOpenOrdersModal}
                className="taj-surface rounded-[18px] p-3 flex flex-col gap-2 text-left hover:border-[var(--taj-pine)] transition cursor-pointer"
              >
                <div className="flex items-center justify-between">
                  <span className="w-9 h-9 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center">
                    <ShoppingBag className="w-4 h-4" />
                  </span>
                  <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
                </div>
                <div>
                  <p className="text-[12px] font-extrabold text-[var(--taj-ink)]">My Orders</p>
                  <p className="text-[10px] text-[var(--taj-ink-muted)]">History</p>
                </div>
              </button>

              <button
                type="button"
                onClick={onOpenTrackModal}
                className="taj-surface rounded-[18px] p-3 flex flex-col gap-2 text-left hover:border-[var(--taj-pine)] transition cursor-pointer"
              >
                <div className="flex items-center justify-between">
                  <span className="w-9 h-9 rounded-xl bg-[#ECFDF5] text-[#15803D] flex items-center justify-center relative">
                    <Bike className="w-4 h-4" />
                    {activeOrdersCount > 0 && (
                      <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#16A34A] ring-2 ring-white animate-pulse" />
                    )}
                  </span>
                  <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
                </div>
                <div>
                  <p className="text-[12px] font-extrabold text-[var(--taj-ink)]">Live Track</p>
                  <p className="text-[10px] text-[var(--taj-ink-muted)]">
                    {activeOrdersCount > 0 ? `${activeOrdersCount} active` : 'Track order'}
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={onOpenOffers}
                className="taj-surface rounded-[18px] p-3 flex flex-col gap-2 text-left hover:border-[var(--taj-pine)] transition cursor-pointer"
              >
                <div className="flex items-center justify-between">
                  <span className="w-9 h-9 rounded-xl bg-[#FEF3C7] text-[#D97706] flex items-center justify-center">
                    <Gift className="w-4 h-4" />
                  </span>
                  <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
                </div>
                <div>
                  <p className="text-[12px] font-extrabold text-[var(--taj-ink)]">Offers</p>
                  <p className="text-[10px] text-[var(--taj-ink-muted)]">Codes &amp; pts</p>
                </div>
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN */}
        <div className="space-y-4 md:col-span-7">
          <div>
            <h4 className="text-[13px] font-extrabold text-[var(--taj-ink)] mb-2">
              Preferences &amp; Store Status
            </h4>
            <div className="taj-surface rounded-[20px] overflow-hidden divide-y divide-[var(--taj-border)]">
              {/* Live Kitchen Working Status */}
              <div className="px-3.5 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      statusMode === 'open'
                        ? 'bg-[#ECFDF5] text-[#15803D]'
                        : statusMode === 'rush'
                        ? 'bg-[#FEF3C7] text-[#B45309]'
                        : 'bg-[#F1F5F9] text-[#475569]'
                    }`}
                  >
                    <Radio className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)] truncate">
                      Kitchen Status:{' '}
                      {statusMode === 'open'
                        ? 'Open Now'
                        : statusMode === 'rush'
                        ? 'High Rush'
                        : 'Closed'}
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)] truncate">
                      Operating Hours: {openTime} – {closeTime}
                    </p>
                  </div>
                </div>
                {onRefreshStatus && (
                  <button
                    type="button"
                    onClick={onRefreshStatus}
                    className="px-3 py-1.5 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[11px] font-extrabold text-[var(--taj-ink)] hover:border-[var(--taj-pine)] transition flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Sync</span>
                  </button>
                )}
              </div>

              {/* Saved Delivery Addresses */}
              <div>
                <button
                  type="button"
                  onClick={() => toggleSection('address')}
                  className="w-full px-3.5 py-3 flex items-center gap-3 text-left hover:bg-[var(--taj-bg)]/70 transition cursor-pointer"
                >
                  <span className="w-9 h-9 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center shrink-0">
                    <MapPin className="w-4 h-4" />
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                      Saved Delivery Addresses ({savedAddresses.length})
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)] truncate">
                      {selectedAddress?.address
                        ? `Active: ${
                            selectedAddress.label || selectedAddress.tag
                              ? `${formatAddressTagLabel(selectedAddress.label || selectedAddress.tag)} — `
                              : ''
                          }${selectedAddress.address}`
                        : `Kitchen: ${selectedBranch?.label}`}
                    </p>
                  </div>
                  {openSection === 'address' ? (
                    <ChevronDown className="w-4 h-4 text-[var(--taj-pine)]" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
                  )}
                </button>

                {openSection === 'address' && (
                  <div className="px-3.5 pb-3.5 pt-2.5 bg-[var(--taj-bg)]/60 space-y-2.5 animate-pop-in">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)]">
                        Your Saved Addresses
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenAddressModal?.()}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[var(--taj-pine)] text-[var(--taj-cta-text)] text-[10.5px] font-extrabold shadow-xs cursor-pointer hover:opacity-95 transition"
                      >
                        <Plus className="w-3 h-3 stroke-[2.6]" />
                        <span>Add New</span>
                      </button>
                    </div>

                    {savedAddresses.length === 0 ? (
                      <div className="rounded-2xl bg-[var(--taj-surface)] border border-dashed border-[var(--taj-border)] p-4 text-center space-y-2">
                        <div className="w-10 h-10 rounded-full bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] mx-auto flex items-center justify-center">
                          <MapPin className="w-5 h-5" />
                        </div>
                        <p className="text-[12px] font-extrabold text-[var(--taj-ink)]">
                          No delivery addresses saved yet
                        </p>
                        <p className="text-[10.5px] text-[var(--taj-ink-muted)] leading-relaxed">
                          Pin your doorstep on the interactive map for accurate delivery distance &amp; one-tap checkout.
                        </p>
                        <button
                          type="button"
                          onClick={() => onOpenAddressModal?.()}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--taj-pine)] text-[var(--taj-cta-text)] text-[11px] font-extrabold cursor-pointer shadow-sm"
                        >
                          <MapPin className="w-3.5 h-3.5" />
                          <span>Pin Address on Map</span>
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {savedAddresses.map((loc) => {
                          const active = loc.id === selectedAddress?.id;
                          const rawTag = String(loc.tag || loc.label || 'Home');
                          const TagIcon =
                            rawTag === 'Work' ? Briefcase : rawTag === 'Other' ? MapPin : Home;
                          const tagDisplay = formatAddressTagLabel(rawTag);
                          const displayAddr = formatShortAddressDisplay(loc) || loc.address;

                          return (
                            <div
                              key={loc.id}
                              className={`w-full p-3 rounded-2xl border space-y-2 transition ${
                                active
                                  ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)] shadow-xs'
                                  : 'bg-[var(--taj-surface)] border-[var(--taj-border)]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[10.5px] font-extrabold text-[var(--taj-ink)]">
                                    <TagIcon className="w-3 h-3 text-[var(--taj-coral)]" />
                                    <span>{tagDisplay}</span>
                                  </span>
                                  {loc.isDefault && (
                                    <span className="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-[var(--taj-pine)] text-[var(--taj-cta-text)]">
                                      Default
                                    </span>
                                  )}
                                  {active && (
                                    <span className="inline-flex items-center gap-0.5 text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-[#ECFDF5] text-[#15803D] border border-[#A7F3D0]">
                                      <Check className="w-2.5 h-2.5 stroke-[2.8]" />
                                      <span>Active</span>
                                    </span>
                                  )}
                                </div>
                                {loc.distanceKm !== null && loc.distanceKm !== undefined && (
                                  <span className="text-[10px] font-extrabold text-[var(--taj-ink-muted)] shrink-0">
                                    📍 {loc.distanceKm} km
                                  </span>
                                )}
                              </div>

                              <button
                                type="button"
                                onClick={() => onSelectAddress?.(loc)}
                                className="w-full text-left cursor-pointer space-y-0.5"
                              >
                                {(loc.name || loc.phone) && (
                                  <p className="text-[11.5px] font-extrabold text-[var(--taj-ink)]">
                                    {loc.name || 'Customer'}
                                    {loc.phone ? ` • +91 ${loc.phone}` : ''}
                                  </p>
                                )}
                                <p
                                  className="text-[11px] text-[var(--taj-ink-muted)] leading-snug"
                                  title={loc.address}
                                >
                                  {displayAddr}
                                </p>
                                {loc.instructions && (
                                  <p className="text-[10px] font-semibold text-[var(--taj-coral)] truncate">
                                    Note: {loc.instructions}
                                  </p>
                                )}
                              </button>

                              <div className="pt-1.5 border-t border-[var(--taj-border)] flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {!active && (
                                    <button
                                      type="button"
                                      onClick={() => onSelectAddress?.(loc)}
                                      className="px-2.5 py-1 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[10px] font-extrabold text-[var(--taj-ink)] hover:border-[var(--taj-pine)] cursor-pointer"
                                    >
                                      Use for Order
                                    </button>
                                  )}
                                  {!loc.isDefault && onSetDefaultAddress && (
                                    <button
                                      type="button"
                                      onClick={() => onSetDefaultAddress(loc.id)}
                                      className="px-2.5 py-1 rounded-full taj-pill text-[10px] font-bold text-[var(--taj-pine)] cursor-pointer"
                                    >
                                      Set Default
                                    </button>
                                  )}
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  {onEditAddressModal && (
                                    <button
                                      type="button"
                                      onClick={() => onEditAddressModal(loc)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[10px] font-bold text-[var(--taj-ink)] hover:border-[var(--taj-coral)] cursor-pointer"
                                    >
                                      <Edit3 className="w-3 h-3 text-[var(--taj-coral)]" />
                                      <span>Edit</span>
                                    </button>
                                  )}
                                  {onDeleteAddress && (
                                    <button
                                      type="button"
                                      aria-label="Delete address"
                                      onClick={() => onDeleteAddress(loc.id)}
                                      className="p-1.5 rounded-full text-[var(--taj-ink-muted)] hover:text-[#DC2626] hover:bg-[#FEF2F2] transition cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Notifications & Alerts */}
              <div>
                <button
                  type="button"
                  onClick={() => toggleSection('notifs')}
                  className="w-full px-3.5 py-3 flex items-center gap-3 text-left hover:bg-[var(--taj-bg)]/70 transition cursor-pointer"
                >
                  <span className="w-9 h-9 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center shrink-0">
                    <Bell className="w-4 h-4" />
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                      Notifications &amp; Alerts
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)]">
                      Order status, fresh batch &amp; offer alerts
                    </p>
                  </div>
                  {openSection === 'notifs' ? (
                    <ChevronDown className="w-4 h-4 text-[var(--taj-pine)]" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
                  )}
                </button>

                {openSection === 'notifs' && (
                  <div className="px-4 py-2 bg-[var(--taj-bg)]/60 animate-pop-in">
                    <SettingToggleRow
                      label="Live Order Status Updates"
                      sub="Real-time alerts from kitchen prep to doorstep"
                      enabled={settings.orderAlerts}
                      onToggle={async () => {
                        const enabling = !settings.orderAlerts;
                        onUpdateSettings({ orderAlerts: enabling });
                        if (!enabling || typeof Notification === 'undefined') return;
                        const activeOrd = orders.find((o) => !['Delivered', 'Cancelled', 'Undelivered'].includes(o.status));
                        const rawOrderId = activeOrd?.rawId || activeOrd?.id || '';
                        const tok = activeOrd?.trackingToken || '';
                        let accessToken = '';
                        try {
                          const sess = await getCustomerSession();
                          accessToken = sess?.access_token || '';
                        } catch {}
                        const perm = getSystemNotificationPermission();
                        if (perm === 'granted') {
                          syncActivePushSubscriptionForOrder({
                            orderId: rawOrderId,
                            customerPhone: userPhone || '',
                            trackingToken: tok,
                            accessToken
                          }).catch(() => {});
                        } else if (perm === 'default') {
                          await subscribeOrderWebPush({
                            orderId: rawOrderId,
                            customerPhone: userPhone || '',
                            trackingToken: tok,
                            accessToken,
                            requestPermission: true
                          });
                        }
                      }}
                    />
                    <SettingToggleRow
                      label="Fresh Kitchen Batch Drops"
                      sub="Notify when fresh Dum Biryani &amp; Bowls open"
                      enabled={settings.batchAlerts}
                      onToggle={() => onUpdateSettings({ batchAlerts: !settings.batchAlerts })}
                    />
                    <SettingToggleRow
                      label="WhatsApp Offers &amp; Deals"
                      sub="Receive active coupon updates from kitchen"
                      enabled={settings.whatsappOffers}
                      onToggle={() => onUpdateSettings({ whatsappOffers: !settings.whatsappOffers })}
                    />
                    <SettingToggleRow
                      label="Cart Chime Feedback"
                      sub="Subtle audio tone when adding items to your tray"
                      enabled={settings.soundEffects}
                      onToggle={() => onUpdateSettings({ soundEffects: !settings.soundEffects })}
                    />
                  </div>
                )}
              </div>

              {/* Avatar & Character */}
              <button
                type="button"
                onClick={onOpenAvatarPicker}
                className="w-full px-3.5 py-3 flex items-center gap-3 text-left hover:bg-[var(--taj-bg)]/70 transition cursor-pointer"
              >
                <span className="w-9 h-9 rounded-xl bg-[#FEF3C7] text-[#D97706] flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4" />
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                    Avatar &amp; Character
                  </p>
                  <p className="text-[10.5px] text-[var(--taj-ink-muted)]">
                    {activeAvatar?.label || 'Choose your character'}
                  </p>
                </div>
                <span
                  className="w-8 h-8 rounded-full flex items-center justify-center text-[17px] border border-white shadow-sm shrink-0"
                  style={{ backgroundColor: activeAvatar?.bg || '#FBECE9' }}
                >
                  {activeAvatar?.emoji || '👨‍🍳'}
                </span>
                <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
              </button>

              {/* Taste & Dining Defaults */}
              <div>
                <button
                  type="button"
                  onClick={() => toggleSection('spice')}
                  className="w-full px-3.5 py-3 flex items-center gap-3 text-left hover:bg-[var(--taj-bg)]/70 transition cursor-pointer"
                >
                  <span className="w-9 h-9 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center shrink-0">
                    <Flame className="w-4 h-4" />
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                      Taste &amp; Dining Defaults
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)]">
                      Default: {settings.defaultSpice} • Cutlery: {settings.includeCutlery ? 'Yes' : 'No'}
                    </p>
                  </div>
                  {openSection === 'spice' ? (
                    <ChevronDown className="w-4 h-4 text-[var(--taj-pine)]" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
                  )}
                </button>

                {openSection === 'spice' && (
                  <div className="px-4 py-3 bg-[var(--taj-bg)]/60 space-y-3 animate-pop-in">
                    <div>
                      <p className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)] mb-1.5">
                        Default Spice Level
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {['Mild Herb', 'Balanced Taj', 'Smoky Pepper'].map((sp) => (
                          <button
                            key={sp}
                            type="button"
                            onClick={() => onUpdateSettings({ defaultSpice: sp })}
                            className={`px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer ${
                              settings.defaultSpice === sp
                                ? 'bg-[var(--taj-pine)] text-white'
                                : 'bg-[var(--taj-surface)] text-[var(--taj-ink-muted)] border border-[var(--taj-border)]'
                            }`}
                          >
                            {sp}
                          </button>
                        ))}
                      </div>
                    </div>

                    <SettingToggleRow
                      label="Compostable Cutlery &amp; Napkins"
                      sub="Include wooden spoons &amp; wipes with bowls"
                      enabled={settings.includeCutlery}
                      onToggle={() =>
                        onUpdateSettings({ includeCutlery: !settings.includeCutlery })
                      }
                    />
                  </div>
                )}
              </div>

              {/* Appearance & Theme */}
              <div className="px-3.5 py-3 space-y-2.5">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center shrink-0">
                    {theme === 'sage' ? (
                      <Leaf className="w-4 h-4 text-[#112A25]" />
                    ) : theme === 'plum' ? (
                      <Moon className="w-4 h-4 text-[#F09C8E]" />
                    ) : (
                      <SunMedium className="w-4 h-4" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                      Storefront Palette
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)]">
                      {theme === 'sage'
                        ? 'Fresh Sage (Minimalist Pine & Mint)'
                        : theme === 'plum'
                        ? 'Midnight Plum (Evening Velvet)'
                        : 'Taj Cream (Plum Hero & Warm Alabaster)'}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { id: 'cream', label: 'Taj Cream' },
                    { id: 'sage', label: 'Fresh Sage' },
                    { id: 'plum', label: 'Midnight' },
                  ].map((opt) => {
                    const active = theme === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onSelectTheme(opt.id)}
                        className={`py-1.5 px-2.5 rounded-full text-[11px] font-extrabold transition cursor-pointer ${
                          active
                            ? 'bg-[var(--taj-pine)] text-white shadow-sm'
                            : 'bg-[var(--taj-bg)] text-[var(--taj-ink-muted)] border border-[var(--taj-border)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Support & About */}
          <div>
            <h4 className="text-[13px] font-extrabold text-[var(--taj-ink)] mb-2">Support</h4>
            <div className="taj-surface rounded-[20px] overflow-hidden divide-y divide-[var(--taj-border)]">
              <div>
                <button
                  type="button"
                  onClick={() => toggleSection('support')}
                  className="w-full px-3.5 py-3 flex items-center gap-3 text-left hover:bg-[var(--taj-bg)]/70 transition cursor-pointer"
                >
                  <span className="w-9 h-9 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center shrink-0">
                    <HelpCircle className="w-4 h-4" />
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                      Help &amp; Support
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)]">
                      Call or WhatsApp {selectedBranch?.name || 'SMM Taj Imperia'} directly
                    </p>
                  </div>
                  {openSection === 'support' ? (
                    <ChevronDown className="w-4 h-4 text-[var(--taj-pine)]" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
                  )}
                </button>

                {openSection === 'support' && (
                  <div className="px-3.5 py-3 bg-[var(--taj-bg)]/60 grid grid-cols-1 sm:grid-cols-2 gap-2.5 animate-pop-in">
                    <a
                      href={`https://wa.me/${whatsappNumber}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-2.5 rounded-2xl bg-[var(--taj-surface)] border border-[#16A34A]/25 flex items-center justify-between"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="w-8 h-8 rounded-xl bg-[#ECFDF5] text-[#15803D] flex items-center justify-center">
                          <MessageCircle className="w-4 h-4" />
                        </span>
                        <div>
                          <p className="text-[11.5px] font-extrabold text-[var(--taj-ink)]">WhatsApp</p>
                          <p className="text-[10px] text-[var(--taj-ink-muted)]">{kitchenPhoneRaw}</p>
                        </div>
                      </div>
                      <span className="px-2.5 py-1 rounded-full bg-[#15803D] text-white text-[10px] font-bold">
                        Chat
                      </span>
                    </a>

                    <a
                      href={telHref}
                      className="p-2.5 rounded-2xl bg-[var(--taj-surface)] border border-[var(--taj-border)] flex items-center justify-between"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="w-8 h-8 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center">
                          <Phone className="w-4 h-4" />
                        </span>
                        <div>
                          <p className="text-[11.5px] font-extrabold text-[var(--taj-ink)]">Call Kitchen</p>
                          <p className="text-[10px] text-[var(--taj-ink-muted)]">{kitchenPhoneRaw}</p>
                        </div>
                      </div>
                      <span className="px-2.5 py-1 rounded-full bg-[var(--taj-pine)] text-white text-[10px] font-bold">
                        Call
                      </span>
                    </a>
                  </div>
                )}
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => toggleSection('about')}
                  className="w-full px-3.5 py-3 flex items-center gap-3 text-left hover:bg-[var(--taj-bg)]/70 transition cursor-pointer"
                >
                  <span className="w-9 h-9 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center shrink-0">
                    <Info className="w-4 h-4" />
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                      About {selectedBranch?.name || 'SMM Taj Imperia'}
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)]">
                      Kitchen hours, delivery radius &amp; address
                    </p>
                  </div>
                  {openSection === 'about' ? (
                    <ChevronDown className="w-4 h-4 text-[var(--taj-pine)]" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
                  )}
                </button>

                {openSection === 'about' && (
                  <div className="px-4 py-3 bg-[var(--taj-bg)]/60 text-[11.5px] text-[var(--taj-ink-muted)] space-y-1.5 animate-pop-in">
                    <p className="font-bold text-[var(--taj-ink)]">
                      {selectedBranch?.branch || 'SMM Taj Imperia • Ramanagara'}
                      {selectedBranch?.restaurantType ? ` · ${selectedBranch.restaurantType}` : ''}
                    </p>
                    <p>{selectedBranch?.fullAddress}</p>
                    <p className="font-semibold text-[var(--taj-coral)]">
                      Open Daily: {openTime} – {closeTime} • Free delivery within 3 km (max {selectedBranch?.deliveryRadiusKm || 7} km)
                    </p>
                    {Array.isArray(selectedBranch?.menuPolicies) && selectedBranch.menuPolicies.length > 0 && (
                      <ul className="pt-1.5 border-t border-[var(--taj-border)] space-y-1 text-[10.5px]">
                        {selectedBranch.menuPolicies.map((policy, idx) => (
                          <li key={idx}>• {policy}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {isLoggedIn && (
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={onSignOut}
                className="w-full py-3 rounded-2xl bg-[var(--taj-surface)] hover:bg-[var(--taj-coral-soft)] border border-[var(--taj-border)] text-[#DC2626] text-[13px] font-extrabold flex items-center justify-center gap-2 transition cursor-pointer shadow-xs"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>

              {typeof onOpenDeleteAccount === 'function' && (
                <button
                  type="button"
                  onClick={onOpenDeleteAccount}
                  data-testid="profile-delete-account-btn"
                  className="w-full py-2.5 rounded-2xl bg-[var(--taj-surface-soft)] hover:bg-[#FEE2E2]/70 dark:hover:bg-[#7F1D1D]/30 border border-[#FECACA] dark:border-[#991B1B]/60 text-[#B91C1C] dark:text-[#FCA5A5] text-[12.5px] font-bold flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Account</span>
                </button>
              )}
            </div>
          )}

          <div className="flex items-center justify-between text-[10.5px] text-[var(--taj-ink-muted)] px-1">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--taj-pine)]" />
              Freshly Plated Guarantee
            </span>
            <span className="inline-flex items-center gap-1">
              <Lock className="w-3.5 h-3.5 text-[var(--taj-coral)]" />
              Secured by SMM Taj Imperia
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
