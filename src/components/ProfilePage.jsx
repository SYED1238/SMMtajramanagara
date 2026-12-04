import React, { useState } from 'react';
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
  Check,
  Gift,
  SunMedium,
  Leaf,
  Moon,
  Radio,
  RefreshCw,
} from 'lucide-react';
import { MENU_ITEMS } from '../data/tajData';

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
  items = MENU_ITEMS,
  isLoggedIn,
  onSignIn,
  onSignOut,
  userName,
  activeAvatar,
  onOpenAvatarPicker,
  orders,
  favorites,
  onToggleFavorite,
  onQuickAdd,
  onOpenOrdersModal,
  onOpenTrackModal,
  onOpenOffers,
  branches,
  selectedBranch,
  onSelectBranch,
  onAddAddress,
  settings,
  onUpdateSettings,
  theme,
  onSelectTheme,
  statusMode,
  openTime = '11:00 AM',
  closeTime = '11:30 PM',
  onRefreshStatus,
}) {
  const [openSection, setOpenSection] = useState(null);
  const [newAddressText, setNewAddressText] = useState('');
  const [newLabelText, setNewLabelText] = useState('Home • Personal');

  const toggleSection = (key) => setOpenSection((prev) => (prev === key ? null : key));

  const favoriteItems = items.filter((i) => favorites.includes(i.id));
  const activeOrdersCount = orders.filter((o) => !['Delivered', 'Cancelled', 'Undelivered'].includes(o.status)).length;

  const handleSaveNewAddress = (e) => {
    e.preventDefault();
    if (!newAddressText.trim()) return;
    onAddAddress(newAddressText.trim(), newLabelText.trim() || 'Saved Address');
    setNewAddressText('');
  };

  // === GUEST VIEW ===
  if (!isLoggedIn) {
    return (
      <div className="max-w-[920px] mx-auto w-full px-3.5 md:px-6 pb-6 md:py-6 space-y-4 animate-pop-in">
        <h2 className="text-[20px] md:text-[24px] font-extrabold text-[var(--taj-ink)]">
          Profile
        </h2>

        <div className="taj-profile-hero rounded-[24px] p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-3.5">
            <button
              type="button"
              onClick={onOpenAvatarPicker}
              className="w-[68px] h-[68px] rounded-full bg-[var(--taj-surface)] border-[3px] border-white shadow-md flex items-center justify-center text-[32px] shrink-0 cursor-pointer hover:scale-105 transition"
              title="Choose your character avatar"
            >
              {activeAvatar?.emoji || '🍽️'}
            </button>
            <div>
              <h3 className="text-[18px] font-extrabold text-[var(--taj-ink)] leading-tight">
                Welcome to SMM Taj Imperia 👋
              </h3>
              <p className="text-[12.5px] font-semibold text-[var(--taj-ink-muted)]">
                Good food, good mood
              </p>
              <p className="text-[11px] text-[var(--taj-ink-muted)] mt-1">
                Sign in to track live kitchen orders, manage addresses, and save your favorite bowls.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSignIn}
            className="w-full py-3 px-4 rounded-2xl bg-[var(--taj-surface)] hover:opacity-95 border border-[var(--taj-border)] shadow-sm flex items-center justify-center gap-2.5 text-[13px] font-extrabold text-[var(--taj-ink)] transition cursor-pointer"
          >
            <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
              />
            </svg>
            <span>Continue with Google (Sign In)</span>
          </button>
        </div>

        <div>
          <h4 className="text-[12.5px] font-extrabold text-[var(--taj-ink)] mb-2">Quick Access</h4>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onOpenTrackModal}
              className="taj-surface rounded-[18px] p-3 text-left flex flex-col gap-2 cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <span className="w-9 h-9 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center">
                  <Bike className="w-4 h-4" />
                </span>
                <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
              </div>
              <div>
                <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">Track Orders</p>
                <p className="text-[10.5px] text-[var(--taj-ink-muted)]">Live delivery status</p>
              </div>
            </button>

            <button
              type="button"
              onClick={onOpenOffers}
              className="taj-surface rounded-[18px] p-3 text-left flex flex-col gap-2 cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <span className="w-9 h-9 rounded-xl bg-[#FEF3C7] text-[#D97706] flex items-center justify-center">
                  <Gift className="w-4 h-4" />
                </span>
                <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
              </div>
              <div>
                <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">Special Offers</p>
                <p className="text-[10.5px] text-[var(--taj-ink-muted)]">Promo codes &amp; points</p>
              </div>
            </button>
          </div>
        </div>

        <div className="flex items-center justify-center gap-1.5 text-[11px] font-semibold text-[var(--taj-ink-muted)] pt-1">
          <Lock className="w-3.5 h-3.5 text-[var(--taj-coral)]" />
          <span>Encrypted &amp; Secured by SMM Taj Imperia</span>
        </div>
      </div>
    );
  }

  // === SAVERA PARADISE LOGGED-IN PROFILE & ALL SETTINGS ===
  return (
    <div className="max-w-[1260px] mx-auto w-full px-3.5 md:px-6 pb-6 md:py-5 animate-pop-in">
      <h2 className="text-[20px] md:text-[24px] font-extrabold text-[var(--taj-ink)] mb-3 md:mb-5">
        Profile &amp; Settings
      </h2>

      <div className="space-y-4 md:space-y-0 md:grid md:grid-cols-12 md:gap-6 md:items-start">
        {/* LEFT COLUMN */}
        <div className="space-y-4 md:col-span-5">
          {/* 1. Profile Hero Card */}
          <div className="taj-profile-hero rounded-[24px] p-4 shadow-sm">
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
                <div className="flex items-center gap-1.5">
                  <h3 className="text-[18px] font-extrabold text-[var(--taj-ink)] truncate">
                    Hi, {userName.split(' ')[0]}
                  </h3>
                  <span className="text-[18px]">👋</span>
                </div>
                <p className="text-[12px] font-semibold text-[var(--taj-ink-muted)]">
                  Good food, good mood
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--taj-surface)] border border-[var(--taj-border)] text-[10px] font-bold text-[var(--taj-ink)]">
                    <Phone className="w-2.5 h-2.5 text-[var(--taj-coral)]" />
                    +91 98765 43210
                  </span>
                  <span className="text-[10.5px] font-medium text-[var(--taj-ink-muted)]">
                    armaan@smmtaj.in
                  </span>
                </div>
              </div>
            </div>

            {/* Savera Two Stat Pills */}
            <div className="grid grid-cols-2 gap-2.5 mt-4">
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
                    {favorites.length}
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
                      <img
                        src={dish.image}
                        alt={dish.name}
                        className="w-11 h-11 rounded-lg object-cover shrink-0"
                      />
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
                        className="w-7 h-7 rounded-full bg-[var(--taj-pine)] text-white flex items-center justify-center cursor-pointer"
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
            <div className="grid grid-cols-2 gap-2.5">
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
                  <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">My orders</p>
                  <p className="text-[10.5px] text-[var(--taj-ink-muted)]">History &amp; reorder</p>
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
                  <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">Live Track</p>
                  <p className="text-[10.5px] text-[var(--taj-ink-muted)]">
                    {activeOrdersCount > 0 ? `${activeOrdersCount} active order` : 'Live delivery status'}
                  </p>
                </div>
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Preferences + Store Working Status Control + Support */}
        <div className="space-y-4 md:col-span-7">
          <div>
            <h4 className="text-[13px] font-extrabold text-[var(--taj-ink)] mb-2">
              Preferences &amp; Store Status
            </h4>
            <div className="taj-surface rounded-[20px] overflow-hidden divide-y divide-[var(--taj-border)]">
              {/* Live Kitchen Working Status (Synced with Admin Kitchen Hours) */}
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
                      Saved Addresses &amp; Branch
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)] truncate">
                      Active: {selectedBranch.label}
                    </p>
                  </div>
                  {openSection === 'address' ? (
                    <ChevronDown className="w-4 h-4 text-[var(--taj-pine)]" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)]" />
                  )}
                </button>

                {openSection === 'address' && (
                  <div className="px-3.5 pb-3.5 pt-1 bg-[var(--taj-bg)]/60 space-y-2 animate-pop-in">
                    <div className="space-y-1.5">
                      {branches.map((loc) => {
                        const active = loc.id === selectedBranch.id;
                        return (
                          <button
                            key={loc.id}
                            type="button"
                            onClick={() => onSelectBranch(loc)}
                            className={`w-full px-3 py-2 rounded-xl flex items-center justify-between text-left transition cursor-pointer border ${
                              active
                                ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)]'
                                : 'bg-[var(--taj-surface)] border-[var(--taj-border)]'
                            }`}
                          >
                            <div className="min-w-0">
                              <p className="text-[11.5px] font-bold text-[var(--taj-ink)] truncate">
                                {loc.label}
                              </p>
                              <p className="text-[10px] text-[var(--taj-ink-muted)]">
                                {loc.branch} • {loc.eta}
                              </p>
                            </div>
                            {active && (
                              <span className="w-5 h-5 rounded-full bg-[var(--taj-pine)] text-white flex items-center justify-center shrink-0">
                                <Check className="w-3 h-3 stroke-[3]" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    <form onSubmit={handleSaveNewAddress} className="pt-1 flex gap-2">
                      <input
                        type="text"
                        value={newLabelText}
                        onChange={(e) => setNewLabelText(e.target.value)}
                        placeholder="Label"
                        className="w-24 px-2.5 py-2 rounded-xl bg-[var(--taj-surface)] border border-[var(--taj-border)] text-[11px] font-semibold focus:outline-none"
                      />
                      <input
                        type="text"
                        value={newAddressText}
                        onChange={(e) => setNewAddressText(e.target.value)}
                        placeholder="Add street, villa or landmark..."
                        className="flex-1 px-3 py-2 rounded-xl bg-[var(--taj-surface)] border border-[var(--taj-border)] text-[11.5px] focus:outline-none"
                      />
                      <button
                        type="submit"
                        className="px-3 py-2 rounded-xl bg-[var(--taj-pine)] text-white text-[11px] font-bold shrink-0 cursor-pointer"
                      >
                        Add
                      </button>
                    </form>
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
                      onToggle={() => onUpdateSettings({ orderAlerts: !settings.orderAlerts })}
                    />
                    <SettingToggleRow
                      label="Fresh Kitchen Batch Drops"
                      sub="Notify when fresh Dum Biryani &amp; Bowls open"
                      enabled={settings.batchAlerts}
                      onToggle={() => onUpdateSettings({ batchAlerts: !settings.batchAlerts })}
                    />
                    <SettingToggleRow
                      label="WhatsApp Offers &amp; Deals"
                      sub="Exclusive coupons like TAJ15 and free delivery"
                      enabled={settings.whatsappOffers}
                      onToggle={() => onUpdateSettings({ whatsappOffers: !settings.whatsappOffers })}
                    />
                    <SettingToggleRow
                      label="Cart &amp; Chime Feedback"
                      sub="Subtle audio tone when updating your tray"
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

              {/* Spice & Dining Defaults */}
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
                      Default: {settings.defaultSpice}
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
                      Call or WhatsApp SMM Taj Imperia directly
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
                      href="https://wa.me/917829742661"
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
                          <p className="text-[10px] text-[var(--taj-ink-muted)]">+91 78297 42661</p>
                        </div>
                      </div>
                      <span className="px-2.5 py-1 rounded-full bg-[#15803D] text-white text-[10px] font-bold">
                        Chat
                      </span>
                    </a>

                    <a
                      href="tel:+917829742661"
                      className="p-2.5 rounded-2xl bg-[var(--taj-surface)] border border-[var(--taj-border)] flex items-center justify-between"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="w-8 h-8 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center">
                          <Phone className="w-4 h-4" />
                        </span>
                        <div>
                          <p className="text-[11.5px] font-extrabold text-[var(--taj-ink)]">Call Kitchen</p>
                          <p className="text-[10px] text-[var(--taj-ink-muted)]">+91 78297 42661</p>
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
                      About SMM Taj Imperia
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)]">
                      Kitchen hours, freshness &amp; quality standards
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
                      SMM Taj Imperia — Royal Bowls, Charcoal Grills &amp; Fresh Plates
                    </p>
                    <p>
                      Every bowl and platter is prepared fresh to order with saffron basmati, charcoal-seared proteins, and stone-ground herb emulsions.
                    </p>
                    <p className="font-semibold text-[var(--taj-coral)]">
                      Open Daily: 11:00 AM – 11:30 PM • Delivery &amp; Self-Pickup
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onSignOut}
            className="w-full py-3 rounded-2xl bg-[var(--taj-surface)] hover:bg-[var(--taj-coral-soft)] border border-[var(--taj-border)] text-[#DC2626] text-[13px] font-extrabold flex items-center justify-center gap-2 transition cursor-pointer shadow-xs"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>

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
