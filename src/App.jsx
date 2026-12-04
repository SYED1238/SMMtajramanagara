import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  MENU_ITEMS,
  STORE_BRANCHES,
  INITIAL_ORDERS,
  AVATAR_PRESETS,
} from './data/tajData';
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

const INITIAL_CART = [
  {
    cartKey: 'taj-royal-shahi-bowl::regular::Balanced Taj::',
    dish: MENU_ITEMS.find((i) => i.id === 'taj-royal-shahi-bowl'),
    portion: MENU_ITEMS.find((i) => i.id === 'taj-royal-shahi-bowl').portions[0],
    spiceLevel: 'Balanced Taj',
    addOns: [],
    quantity: 1,
    unitPrice: 349,
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState('home'); // 'home' | 'menu' | 'cart' | 'offers' | 'profile'
  const [branches, setBranches] = useState(STORE_BRANCHES);
  const [selectedBranch, setSelectedBranch] = useState(STORE_BRANCHES[0]);
  const [activeCategory, setActiveCategory] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDish, setSelectedDish] = useState(null);
  const [cart, setCart] = useState(INITIAL_CART);
  const [orders, setOrders] = useState(INITIAL_ORDERS);
  const [favorites, setFavorites] = useState([
    'taj-royal-shahi-bowl',
    'harvest-herb-paneer-bowl',
    'saffron-pistachio-tres-leches',
  ]);
  const [toastMessage, setToastMessage] = useState('');
  const [points, setPoints] = useState(520);

  // Savera Kitchen Working Status state: 'open' | 'rush' | 'closed'
  const [statusMode, setStatusMode] = useState('open');
  const [rushRemainingSeconds, setRushRemainingSeconds] = useState(1200);

  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('smm-taj-theme') || 'cream';
    } catch {
      return 'cream';
    }
  });

  // Savera Profile & Settings state
  const [isLoggedIn, setIsLoggedIn] = useState(true);
  const [userName] = useState('Armaan Khan');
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

  // Live rush timer countdown matching Savera Paradise working status behavior
  useEffect(() => {
    if (statusMode !== 'rush') return undefined;
    const timer = setInterval(() => {
      setRushRemainingSeconds((prev) => {
        if (prev <= 1) {
          setStatusMode('open');
          return 1200;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [statusMode]);

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? '' : curr));
    }, 2200);
  };

  const handleSelectStatusMode = (nextMode) => {
    setStatusMode(nextMode);
    if (nextMode === 'rush') {
      setRushRemainingSeconds(1200);
      showToast('⚡ Previewing High Kitchen Rush status (20m timer)');
    } else if (nextMode === 'closed') {
      showToast('🌙 Previewing Kitchen Closed browsing-only mode');
    } else {
      showToast('🟢 Kitchen Open Now — ready for orders');
    }
  };

  const handleCycleStatusMode = () => {
    const order = ['open', 'rush', 'closed'];
    const next = order[(order.indexOf(statusMode) + 1) % order.length];
    handleSelectStatusMode(next);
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

  const hasActiveOrder = useMemo(
    () => orders.some((o) => o.status !== 'Delivered'),
    [orders]
  );

  const addToCart = ({ dish, portion, spiceLevel, addOns = [], quantity = 1, unitPrice }) => {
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
      return [...prev, { cartKey, dish, portion, spiceLevel, addOns, quantity, unitPrice }];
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
      .map((id) => MENU_ITEMS.find((m) => m.id === id))
      .filter(Boolean);
    itemsToAdd.forEach((dish) => handleQuickAdd(dish));
    setActiveTab('cart');
  };

  const handleSelectItemById = (itemId) => {
    const found = MENU_ITEMS.find((i) => i.id === itemId);
    if (found) setSelectedDish(found);
  };

  const upsellItems = useMemo(() => {
    const inCartIds = new Set(cart.map((c) => c.dish.id));
    return MENU_ITEMS.filter(
      (i) =>
        !inCartIds.has(i.id) &&
        (i.category === 'desserts' || i.category === 'coolers')
    ).slice(0, 2);
  }, [cart]);

  return (
    <AppShell>
      {/* Savera Rush / Closed Top Working Status Banner */}
      <StoreStatusBanner
        statusMode={statusMode}
        rushRemainingSeconds={rushRemainingSeconds}
        openTime={OPEN_TIME}
        closeTime={CLOSE_TIME}
      />

      {/* Savera Top Navigation Bar */}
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
        onSignOut={() => {
          setIsLoggedIn(false);
          showToast('Signed out of SMM Taj');
        }}
        onSignIn={() => {
          setIsLoggedIn(true);
          showToast('Welcome back to SMM Taj 👋');
        }}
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
              openTime={OPEN_TIME}
              closeTime={CLOSE_TIME}
              onOrderFeatured={(id) => {
                const match = MENU_ITEMS.find((m) => m.id === id) || MENU_ITEMS[0];
                setSelectedDish(match);
              }}
              onExploreMenu={() => {
                document
                  .getElementById('home-menu-section')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            />

            <div id="home-menu-section" className="scroll-mt-20">
              <MenuPage
                items={MENU_ITEMS}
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
              openTime={OPEN_TIME}
              closeTime={CLOSE_TIME}
              onNavigate={setActiveTab}
            />
          </div>
        )}

        {activeTab === 'menu' && (
          <MenuPage
            items={MENU_ITEMS}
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
            upsellItems={upsellItems}
            statusMode={statusMode}
            rushRemainingSeconds={rushRemainingSeconds}
            openTime={OPEN_TIME}
            onUpdateQty={handleUpdateQty}
            onRemoveItem={handleRemoveItem}
            onQuickAdd={handleQuickAdd}
            onClearCart={() => setCart([])}
            onBrowseMenu={() => setActiveTab('menu')}
            onAwardPoints={(pts) => setPoints((p) => p + pts)}
            onOrderCreated={(newOrd) => setOrders((prev) => [newOrd, ...prev])}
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
            isLoggedIn={isLoggedIn}
            onSignIn={() => {
              setIsLoggedIn(true);
              showToast('Signed in as Armaan 👋');
            }}
            onSignOut={() => {
              setIsLoggedIn(false);
              showToast('Signed out');
            }}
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
            onSetStatusMode={handleSelectStatusMode}
          />
        )}
      </main>

      {/* Savera-Style Floating Glass Bottom Navbar + Standalone Floating Profile Button */}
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
