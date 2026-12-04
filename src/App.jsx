import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  CATEGORIES,
  MENU_ITEMS,
  STORE_BRANCHES,
  AVATAR_PRESETS,
} from './data/tajData';
import {
  fetchPublicMenu,
  fetchStoreSettings,
  resolveEffectiveDishInStock,
  resolveStoreStatusMode,
  loadTrackedOrderLookups,
  trackGuestOrders,
  cancelGuestOrder,
} from './services/dataService';
import {
  subscribeTableRealtime,
  getCustomerSession,
  subscribeCustomerAuth,
  signInWithGoogle,
  signOutCustomer,
} from './services/supabaseClient';
import { AppShell } from './components/AppShell';
import { StoreStatusBanner } from './components/StoreStatusBanner';
import { TopBar } from './components/TopBar';
import { HeroBanner } from './components/HeroBanner';
import { StoreFooter } from './components/StoreFooter';
import { MenuPage } from './components/MenuPage';
import { CartPage } from './components/CartPage';
import { OffersPage } from './components/OffersPage';
import { ProfilePage } from './components/ProfilePage';
import { BottomNav } from './components/BottomNav';
import { DishDetailModal } from './components/DishDetailModal';
import { CategoryExplorerModal } from './components/CategoryExplorerModal';
import { TrackOrderModal } from './components/TrackOrderModal';
import { MyOrdersModal } from './components/MyOrdersModal';
import { AvatarPickerModal } from './components/AvatarPickerModal';

const OPEN_TIME = '11:00 AM';
const CLOSE_TIME = '11:30 PM';

const DEFAULT_CART = [
  {
    cartKey: 'taj-royal-shahi-bowl::regular::Balanced Taj::',
    dish: MENU_ITEMS.find((i) => i.id === 'taj-royal-shahi-bowl') || MENU_ITEMS[0],
    portion: (MENU_ITEMS.find((i) => i.id === 'taj-royal-shahi-bowl') || MENU_ITEMS[0])?.portions?.[0] || null,
    spiceLevel: 'Balanced Taj',
    addOns: [],
    quantity: 1,
    unitPrice: (MENU_ITEMS.find((i) => i.id === 'taj-royal-shahi-bowl') || MENU_ITEMS[0])?.price || 349,
  },
];

export default function App({ onNavigatePath }) {
  const [activeTab, setActiveTab] = useState('home'); // 'home' | 'menu' | 'cart' | 'offers' | 'profile'
  const [categories, setCategories] = useState(CATEGORIES);
  const [menuItems, setMenuItems] = useState(MENU_ITEMS);
  const [storeSettings, setStoreSettings] = useState({});
  const [branches, setBranches] = useState(STORE_BRANCHES);
  const [selectedBranch, setSelectedBranch] = useState(STORE_BRANCHES[0]);
  const [activeCategory, setActiveCategory] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDish, setSelectedDish] = useState(null);
  const [cart, setCart] = useState(() => {
    try {
      const saved = localStorage.getItem('smm-taj-cart-v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return DEFAULT_CART;
  });
  const [orders, setOrders] = useState([]);
  const [favorites, setFavorites] = useState(() => {
    try {
      const saved = localStorage.getItem('smm-taj-favs-v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [
      'taj-royal-shahi-bowl',
      'harvest-herb-paneer-bowl',
      'saffron-pistachio-tres-leches',
    ];
  });
  const [toastMessage, setToastMessage] = useState('');
  const [points, setPoints] = useState(() => {
    try {
      const p = Number(localStorage.getItem('smm-taj-points-v1'));
      return Number.isFinite(p) && p >= 0 ? p : 520;
    } catch {
      return 520;
    }
  });

  // Kitchen Working Status state: 'open' | 'rush' | 'closed'
  const [statusMode, setStatusMode] = useState('open');
  const [rushRemainingSeconds, setRushRemainingSeconds] = useState(1200);

  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('smm-taj-theme') || 'cream';
    } catch {
      return 'cream';
    }
  });

  // Customer Profile & Settings state (Supabase Google OAuth + Guest fallback)
  const [authUser, setAuthUser] = useState(null);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [userName, setUserName] = useState(() => {
    try {
      return localStorage.getItem('smm-taj-customer-name') || 'Guest';
    } catch {
      return 'Guest';
    }
  });
  const [userPhone, setUserPhone] = useState(() => {
    try {
      return localStorage.getItem('smm-taj-customer-phone') || '';
    } catch {
      return '';
    }
  });
  const [avatarGender, setAvatarGender] = useState('male');
  const [activeAvatar, setActiveAvatar] = useState(AVATAR_PRESETS.male[0]);
  const [settings, setSettings] = useState({
    orderAlerts: true,
    batchAlerts: true,
    whatsappOffers: true,
    soundEffects: true,
    defaultSpice: 'Balanced Taj',
    includeCutlery: true,
  });

  // Modals
  const [categoryExplorerOpen, setCategoryExplorerOpen] = useState(false);
  const [trackModalOpen, setTrackModalOpen] = useState(false);
  const [myOrdersModalOpen, setMyOrdersModalOpen] = useState(false);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);

  const mainRef = useRef(null);

  const refreshTrackedOrders = useCallback(async () => {
    const lookups = loadTrackedOrderLookups();
    if (lookups.length === 0) return;
    try {
      const liveOrders = await trackGuestOrders(lookups);
      if (Array.isArray(liveOrders)) {
        setOrders(liveOrders);
      }
    } catch {}
  }, []);

  const refreshLiveMenu = useCallback(async (bypassCache = false) => {
    try {
      const data = await fetchPublicMenu({ bypassCache });
      if (Array.isArray(data?.dishes) && data.dishes.length > 0) {
        const cfg = data.settings || {};
        const available = data.dishes.filter((d) => resolveEffectiveDishInStock(d, cfg));
        setMenuItems(available.length > 0 ? available : data.dishes);
      }
      if (Array.isArray(data?.categories) && data.categories.length > 0) {
        setCategories(data.categories);
      }
      if (data?.settings && Object.keys(data.settings).length > 0) {
        setStoreSettings(data.settings);
        const liveMode = resolveStoreStatusMode(data.settings);
        setStatusMode(liveMode === 'busy' ? 'rush' : liveMode);
        if ((liveMode === 'rush' || liveMode === 'busy') && Number(data.settings.pauseUntil) > Date.now()) {
          setRushRemainingSeconds(Math.max(1, Math.ceil((Number(data.settings.pauseUntil) - Date.now()) / 1000)));
        }
      }
    } catch {}
  }, []);

  const refreshLiveSettings = useCallback(async () => {
    try {
      const liveCfg = await fetchStoreSettings({ bypassCache: true });
      if (liveCfg && Object.keys(liveCfg).length > 0) {
        setStoreSettings(liveCfg);
        const liveMode = resolveStoreStatusMode(liveCfg);
        setStatusMode(liveMode === 'busy' ? 'rush' : liveMode);
        if ((liveMode === 'rush' || liveMode === 'busy') && Number(liveCfg.pauseUntil) > Date.now()) {
          setRushRemainingSeconds(Math.max(1, Math.ceil((Number(liveCfg.pauseUntil) - Date.now()) / 1000)));
        }
        return liveCfg;
      }
    } catch {}
    return null;
  }, []);

  useEffect(() => {
    const applyAuthSession = (session) => {
      const user = session?.user || null;
      setAuthUser(user);
      if (user) {
        const display =
          user.user_metadata?.full_name ||
          user.user_metadata?.name ||
          (user.email ? user.email.split('@')[0] : 'SMM Guest');
        setIsLoggedIn(true);
        setUserName(display);
        try {
          localStorage.setItem('smm-taj-customer-name', display);
        } catch {}
      } else {
        setIsLoggedIn(false);
      }
    };

    getCustomerSession().then(applyAuthSession).catch(() => {});
    const stopAuth = subscribeCustomerAuth(applyAuthSession);

    refreshLiveMenu(false);
    refreshTrackedOrders();
    const stopDishes = subscribeTableRealtime('store-dishes', 'dishes', () => refreshLiveMenu(true));
    const stopCats = subscribeTableRealtime('store-cats', 'categories', () => refreshLiveMenu(true));
    const stopSettings = subscribeTableRealtime('store-settings', 'store_settings', () => refreshLiveMenu(true));
    const stopOrders = subscribeTableRealtime('store-orders', 'orders', () => refreshTrackedOrders());

    const onVisibilityOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshLiveSettings();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onVisibilityOrFocus);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityOrFocus);
    }
    const settingsPollIv = setInterval(() => {
      refreshLiveSettings();
    }, 25000);

    return () => {
      stopAuth();
      stopDishes();
      stopCats();
      stopSettings();
      stopOrders();
      clearInterval(settingsPollIv);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onVisibilityOrFocus);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      }
    };
  }, [refreshLiveMenu, refreshLiveSettings, refreshTrackedOrders]);

  useEffect(() => {
    try {
      localStorage.setItem('smm-taj-cart-v1', JSON.stringify(cart));
    } catch {}
  }, [cart]);

  useEffect(() => {
    try {
      localStorage.setItem('smm-taj-favs-v1', JSON.stringify(favorites));
    } catch {}
  }, [favorites]);

  useEffect(() => {
    try {
      localStorage.setItem('smm-taj-points-v1', String(points));
    } catch {}
  }, [points]);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0, behavior: 'instant' });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [activeTab]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('smm-taj-theme', theme);
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, [theme]);

  // Keep storefront open/closed/rush synced continuously with IST clock & Admin kitchen timings
  useEffect(() => {
    const syncClock = () => {
      if (storeSettings && Object.keys(storeSettings).length > 0) {
        const liveMode = resolveStoreStatusMode(storeSettings);
        const normalized = liveMode === 'busy' ? 'rush' : liveMode;
        setStatusMode(normalized);
        if (normalized === 'rush' && Number(storeSettings.pauseUntil) > Date.now()) {
          setRushRemainingSeconds(Math.max(1, Math.ceil((Number(storeSettings.pauseUntil) - Date.now()) / 1000)));
        }
      }
    };
    syncClock();
    const clockIv = setInterval(syncClock, 15000);
    return () => clearInterval(clockIv);
  }, [storeSettings]);

  // Live rush timer countdown matching kitchen working status behavior
  useEffect(() => {
    if (statusMode !== 'rush') return undefined;
    const timer = setInterval(() => {
      setRushRemainingSeconds((prev) => {
        if (prev <= 1) {
          const liveMode = storeSettings && Object.keys(storeSettings).length > 0
            ? resolveStoreStatusMode({ ...storeSettings, isRushPaused: false, pauseUntil: 0 })
            : 'open';
          setStatusMode(liveMode === 'busy' ? 'rush' : liveMode);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [statusMode, storeSettings]);

  const hasActiveOrder = useMemo(
    () => orders.some((o) => !['Delivered', 'Cancelled', 'Undelivered'].includes(o.status)),
    [orders]
  );

  // Gentle polling fallback when an active order is in progress
  useEffect(() => {
    if (!hasActiveOrder) return undefined;
    const iv = setInterval(() => {
      refreshTrackedOrders();
    }, 12000);
    return () => clearInterval(iv);
  }, [hasActiveOrder, refreshTrackedOrders]);

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? '' : curr));
    }, 2200);
  };

  const effectiveOpenTime = storeSettings.openTime || storeSettings.storeOpenTime || OPEN_TIME;
  const effectiveCloseTime = storeSettings.closeTime || storeSettings.storeCloseTime || CLOSE_TIME;

  const handleRefreshKitchenStatus = async () => {
    const cfg = (await refreshLiveSettings()) || storeSettings;
    const liveMode = cfg && Object.keys(cfg).length > 0 ? resolveStoreStatusMode(cfg) : statusMode;
    const openStr = cfg?.openTime || cfg?.storeOpenTime || effectiveOpenTime;
    const closeStr = cfg?.closeTime || cfg?.storeCloseTime || effectiveCloseTime;
    if (liveMode === 'rush' || liveMode === 'busy') {
      showToast(`⚡ High Kitchen Rush • Hours: ${openStr} – ${closeStr}`);
    } else if (liveMode === 'closed') {
      showToast(
        cfg?.storeOpen === false
          ? `🌙 Store Closed by Kitchen • Reopens ${openStr}`
          : `🕒 Kitchen Closed • Hours: ${openStr} – ${closeStr}`
      );
    } else {
      showToast(`🟢 Kitchen Open Now • ${openStr} – ${closeStr}`);
    }
  };

  const handleSignIn = async () => {
    try {
      await signInWithGoogle();
    } catch (err) {
      showToast(err?.message || 'Add Google Client ID & Secret in Supabase Dashboard to sign in');
    }
  };

  const handleSignOut = async () => {
    try {
      await signOutCustomer();
    } catch {}
    setAuthUser(null);
    setIsLoggedIn(false);
    showToast('Signed out of SMM Taj Imperia');
  };

  const handleCycleStatusMode = () => {
    handleRefreshKitchenStatus();
  };

  const handleSelectTheme = (nextTheme) => {
    setTheme(nextTheme);
    const labels = {
      cream: 'Taj Cream palette active',
      sage: 'Fresh Sage palette active',
      plum: 'Midnight Plum palette active',
    };
    showToast(labels[nextTheme] || 'Theme updated');
  };

  const handleToggleTheme = () => {
    const order = ['cream', 'sage', 'plum'];
    const next = order[(order.indexOf(theme) + 1) % order.length];
    handleSelectTheme(next);
  };

  const cartCount = useMemo(
    () => cart.reduce((sum, entry) => sum + entry.quantity, 0),
    [cart]
  );

  const cartTotal = useMemo(
    () => cart.reduce((sum, entry) => sum + entry.unitPrice * entry.quantity, 0),
    [cart]
  );

  const addToCart = ({ dish, portion, spiceLevel, addOns = [], ingredientQuantities = undefined, quantity = 1, unitPrice }) => {
    const portionId = portion?.id || 'default';
    const addOnIds = addOns.map((a) => a.id).toSorted().join(',');
    const cartKey = `${dish.id}::${portionId}::${spiceLevel}::${addOnIds}`;

    setCart((prev) => {
      const existing = prev.find((e) => e.cartKey === cartKey);
      if (existing) {
        return prev.map((e) =>
          e.cartKey === cartKey ? { ...e, quantity: e.quantity + quantity } : e
        );
      }
      return [...prev, { cartKey, dish, portion, spiceLevel, addOns, ingredientQuantities, quantity, unitPrice }];
    });

    showToast(`Added ${dish.name} to cart`);
  };

  const handleQuickAdd = (dish) => {
    addToCart({
      dish,
      portion: dish.portions?.[0] || null,
      spiceLevel: settings.defaultSpice || dish.spiceLevels?.[0] || 'Balanced Taj',
      addOns: [],
      quantity: 1,
      unitPrice: dish.price,
    });
  };

  const handleDecrementDish = (dishId) => {
    setCart((prev) => {
      const idx = prev.findIndex((e) => e.dish.id === dishId);
      if (idx === -1) return prev;
      const entry = prev[idx];
      if (entry.quantity <= 1) {
        return prev.filter((_, i) => i !== idx);
      }
      return prev.map((e, i) => (i === idx ? { ...e, quantity: e.quantity - 1 } : e));
    });
  };

  const handleUpdateQty = (cartKey, delta) => {
    setCart((prev) =>
      prev
        .map((entry) =>
          entry.cartKey === cartKey
            ? { ...entry, quantity: Math.max(0, entry.quantity + delta) }
            : entry
        )
        .filter((entry) => entry.quantity > 0)
    );
  };

  const handleRemoveItem = (cartKey) => {
    setCart((prev) => prev.filter((entry) => entry.cartKey !== cartKey));
  };

  const handleToggleFavorite = (dishId) => {
    setFavorites((prev) => {
      const exists = prev.includes(dishId);
      showToast(exists ? 'Removed from saved dishes' : 'Saved to your favorites ❤️');
      return exists ? prev.filter((id) => id !== dishId) : [...prev, dishId];
    });
  };

  const handleAddAddress = (labelText, branchLabel) => {
    const newLoc = {
      id: `addr-${Date.now()}`,
      label: labelText,
      branch: branchLabel,
      eta: '20–26 mins',
      distance: '2.0 km away',
      mapUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(labelText)}`,
    };
    setBranches((prev) => [newLoc, ...prev]);
    setSelectedBranch(newLoc);
    showToast(`Delivering to ${labelText}`);
  };

  const handleReorder = (ord) => {
    const itemsToAdd = (ord.itemIds || [])
      .map((id) => menuItems.find((m) => m.id === id))
      .filter(Boolean);
    itemsToAdd.forEach((dish) => handleQuickAdd(dish));
    setActiveTab('cart');
  };

  const handleSelectItemById = (itemId) => {
    const found = menuItems.find((i) => i.id === itemId);
    if (found) setSelectedDish(found);
  };

  const upsellItems = useMemo(() => {
    const inCartIds = new Set(cart.map((c) => c.dish.id));
    return menuItems.filter(
      (i) =>
        !inCartIds.has(i.id) &&
        (i.category === 'desserts' || i.category === 'coolers')
    ).slice(0, 2);
  }, [cart, menuItems]);

  return (
    <AppShell>
      {/* Rush / Closed Top Working Status Banner */}
      <StoreStatusBanner
        statusMode={statusMode}
        rushRemainingSeconds={rushRemainingSeconds}
        openTime={effectiveOpenTime}
        closeTime={effectiveCloseTime}
      />

      {/* Top Navigation Bar */}
      <TopBar
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        onOpenCategories={() => setCategoryExplorerOpen(true)}
        onOpenTrack={() => setTrackModalOpen(true)}
        onOpenOrdersModal={() => setMyOrdersModalOpen(true)}
        hasActiveOrder={hasActiveOrder}
        cartCount={cartCount}
        cartTotal={cartTotal}
        selectedBranch={selectedBranch}
        onSelectBranch={(loc) => {
          setSelectedBranch(loc);
          showToast(`Kitchen updated to ${loc.label}`);
        }}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onSelectItemById={handleSelectItemById}
        isLoggedIn={isLoggedIn}
        userName={userName}
        activeAvatar={activeAvatar}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        statusMode={statusMode}
        rushRemainingSeconds={rushRemainingSeconds}
        onCycleStatusMode={handleCycleStatusMode}
        onSignOut={handleSignOut}
        onSignIn={handleSignIn}
      />

      {/* Main Scrollable Viewport */}
      <main
        ref={mainRef}
        className="flex-1 overflow-y-auto md:overflow-visible no-scrollbar"
      >
        {activeTab === 'home' && (
          <div className="space-y-2 md:space-y-3 animate-pop-in">
            <HeroBanner
              statusMode={statusMode}
              rushRemainingSeconds={rushRemainingSeconds}
              openTime={effectiveOpenTime}
              closeTime={effectiveCloseTime}
              onOrderFeatured={(id) => {
                const match = menuItems.find((m) => m.id === id) || menuItems[0];
                if (match) setSelectedDish(match);
              }}
              onExploreMenu={() => {
                document
                  .getElementById('home-menu-section')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            />

            <div id="home-menu-section" className="scroll-mt-20">
              <MenuPage
                items={menuItems}
                categories={categories}
                cart={cart}
                activeCategory={activeCategory}
                onSelectCategory={setActiveCategory}
                onOpenCategoriesModal={() => setCategoryExplorerOpen(true)}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                onSelectDish={(dish) => setSelectedDish(dish)}
                onQuickAdd={handleQuickAdd}
                onIncrementDish={handleQuickAdd}
                onDecrementDish={handleDecrementDish}
                favorites={favorites}
                onToggleFavorite={handleToggleFavorite}
                userName={userName}
                isLoggedIn={isLoggedIn}
                activeAvatar={activeAvatar}
                isEmbedded
              />
            </div>

            <StoreFooter
              selectedBranch={selectedBranch}
              statusMode={statusMode}
              openTime={effectiveOpenTime}
              closeTime={effectiveCloseTime}
              onNavigate={setActiveTab}
              onNavigatePath={onNavigatePath}
            />
          </div>
        )}

        {activeTab === 'menu' && (
          <MenuPage
            items={menuItems}
            categories={categories}
            cart={cart}
            activeCategory={activeCategory}
            onSelectCategory={setActiveCategory}
            onOpenCategoriesModal={() => setCategoryExplorerOpen(true)}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onSelectDish={(dish) => setSelectedDish(dish)}
            onQuickAdd={handleQuickAdd}
            onIncrementDish={handleQuickAdd}
            onDecrementDish={handleDecrementDish}
            favorites={favorites}
            onToggleFavorite={handleToggleFavorite}
            userName={userName}
            isLoggedIn={isLoggedIn}
            activeAvatar={activeAvatar}
          />
        )}

        {activeTab === 'cart' && (
          <CartPage
            cart={cart}
            selectedBranch={selectedBranch}
            storeSettings={storeSettings}
            userName={userName}
            userPhone={userPhone}
            onUpdateCustomerName={(nameVal) => {
              setUserName(nameVal);
              try { localStorage.setItem('smm-taj-customer-name', nameVal); } catch {}
            }}
            onUpdatePhone={(phoneVal) => {
              setUserPhone(phoneVal);
              try { localStorage.setItem('smm-taj-customer-phone', phoneVal); } catch {}
            }}
            upsellItems={upsellItems}
            statusMode={statusMode}
            rushRemainingSeconds={rushRemainingSeconds}
            openTime={effectiveOpenTime}
            onUpdateQty={handleUpdateQty}
            onRemoveItem={handleRemoveItem}
            onQuickAdd={handleQuickAdd}
            onClearCart={() => setCart([])}
            onBrowseMenu={() => setActiveTab('menu')}
            onAwardPoints={(pts) => setPoints((p) => p + pts)}
            onOrderCreated={(newOrd) => setOrders((prev) => [newOrd, ...prev.filter((p) => p.id !== newOrd.id)])}
            onOpenTrack={() => setTrackModalOpen(true)}
          />
        )}

        {activeTab === 'offers' && (
          <OffersPage
            points={points}
            onBrowseMenu={() => setActiveTab('menu')}
          />
        )}

        {activeTab === 'profile' && (
          <ProfilePage
            items={menuItems}
            isLoggedIn={isLoggedIn}
            authUser={authUser}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
            userName={userName}
            activeAvatar={activeAvatar}
            onOpenAvatarPicker={() => setAvatarPickerOpen(true)}
            orders={orders}
            favorites={favorites}
            onToggleFavorite={handleToggleFavorite}
            onQuickAdd={handleQuickAdd}
            onOpenOrdersModal={() => setMyOrdersModalOpen(true)}
            onOpenTrackModal={() => setTrackModalOpen(true)}
            onOpenOffers={() => setActiveTab('offers')}
            branches={branches}
            selectedBranch={selectedBranch}
            onSelectBranch={(loc) => {
              setSelectedBranch(loc);
              showToast(`Active address: ${loc.label}`);
            }}
            onAddAddress={handleAddAddress}
            settings={settings}
            onUpdateSettings={(patch) => {
              setSettings((prev) => ({ ...prev, ...patch }));
              showToast('Preferences saved');
            }}
            theme={theme}
            onSelectTheme={handleSelectTheme}
            statusMode={statusMode}
            openTime={effectiveOpenTime}
            closeTime={effectiveCloseTime}
            onRefreshStatus={handleRefreshKitchenStatus}
          />
        )}
      </main>

      {/* Floating Glass Bottom Navbar + Standalone Floating Profile Button */}
      <BottomNav
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        onOpenCategories={() => setCategoryExplorerOpen(true)}
        onOpenTrack={() => setTrackModalOpen(true)}
        cartCount={cartCount}
        cartTotal={cartTotal}
        hasActiveOrder={hasActiveOrder}
        activeAvatar={activeAvatar}
        isLoggedIn={isLoggedIn}
      />

      {/* Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[var(--taj-plum)] text-white text-[12px] font-bold shadow-xl border border-white/15 whitespace-nowrap animate-pop-in"
        >
          {toastMessage}
        </div>
      )}

      {/* Modals */}
      {selectedDish && (
        <DishDetailModal
          dish={selectedDish}
          isFavorite={favorites.includes(selectedDish.id)}
          onToggleFavorite={handleToggleFavorite}
          onClose={() => setSelectedDish(null)}
          onAddToCart={addToCart}
        />
      )}

      <CategoryExplorerModal
        open={categoryExplorerOpen}
        categories={categories}
        items={menuItems}
        activeCategory={activeCategory}
        onSelectCategory={(cat) => {
          setActiveCategory(cat);
          setActiveTab('menu');
        }}
        onClose={() => setCategoryExplorerOpen(false)}
      />

      <TrackOrderModal
        open={trackModalOpen}
        orders={orders}
        onClose={() => setTrackModalOpen(false)}
        onViewMyOrders={() => setMyOrdersModalOpen(true)}
        onBrowseMenu={() => setActiveTab('menu')}
        onCancelOrder={async (ord) => {
          await cancelGuestOrder({
            orderId: ord.rawId || ord.id,
            trackingToken: ord.trackingToken,
            reason: 'Cancelled by customer within 2-minute window',
          });
          showToast(`Order #${ord.id} cancelled`);
          await refreshTrackedOrders();
        }}
      />

      <MyOrdersModal
        open={myOrdersModalOpen}
        orders={orders}
        onClose={() => setMyOrdersModalOpen(false)}
        onReorder={handleReorder}
        onTrackOrder={() => setTrackModalOpen(true)}
        onExploreMenu={() => setActiveTab('menu')}
      />

      <AvatarPickerModal
        open={avatarPickerOpen}
        currentAvatar={activeAvatar}
        currentGender={avatarGender}
        onSelectAvatar={(av, gender) => {
          setActiveAvatar(av);
          setAvatarGender(gender);
          showToast(`Avatar updated to ${av.label}`);
        }}
        onClose={() => setAvatarPickerOpen(false)}
      />
    </AppShell>
  );
}
