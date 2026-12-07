import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { AVATAR_PRESETS } from './data/tajData';
import {
  fetchPublicMenu,
  fetchStoreSettings,
  computeDishAvailability,
  isComboCategory,
  getCornerCategoryKeysSet,
  isCornerOwnedCategory,
  isCornerOwnedDish,
  resolveStoreStatusMode,
  resolveStoreBranch,
  resolveOrderDistanceAndRules,
  normalizeCornerRecord,
  applyCornerDistanceConfigsMap,
  computeLoyaltyPoints,
  loadTrackedOrderLookups,
  saveTrackedOrderLookup,
  syncCustomerOrders,
  cancelGuestOrder,
  verifyCashfreePayment,
  loadCustomerAddresses,
  saveCustomerAddressRecord,
  deleteCustomerAddressRecord,
  setDefaultCustomerAddressRecord,
  formatAddressTagLabel,
  deleteCustomerAccount,
  clearCustomerLocalState,
} from './services/dataService';
import {
  subscribeTableRealtime,
  getCustomerSession,
  subscribeCustomerAuth,
  signInWithGoogle,
  signOutCustomer,
  updateCustomerMetadata,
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
import { AddressPickerModal } from './components/AddressPickerModal';
import { DeleteAccountModal } from './components/DeleteAccountModal';

const DEFAULT_SETTINGS = {
  orderAlerts: true,
  batchAlerts: true,
  whatsappOffers: true,
  soundEffects: true,
  defaultSpice: 'Balanced Taj',
  includeCutlery: true,
};

function playSoftCartChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
  } catch {}
}

function loadSavedAvatarState() {
  try {
    const raw = localStorage.getItem('smm-taj-avatar-v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.avatar?.id) return parsed;
    }
  } catch {}
  return { avatar: AVATAR_PRESETS.male[0], gender: 'male' };
}

function loadSavedPrefsState() {
  try {
    const raw = localStorage.getItem('smm-taj-prefs-v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return { ...DEFAULT_SETTINGS, ...parsed };
      }
    }
  } catch {}
  return DEFAULT_SETTINGS;
}

function resolveAvatarById(avatarId, genderHint) {
  if (!avatarId) return null;
  const gList = AVATAR_PRESETS[genderHint] || [];
  const inHint = gList.find((a) => a.id === avatarId);
  if (inHint) return { avatar: inHint, gender: genderHint };
  for (const [g, list] of Object.entries(AVATAR_PRESETS)) {
    const match = list.find((a) => a.id === avatarId);
    if (match) return { avatar: match, gender: g };
  }
  return null;
}

export default function App({ onNavigatePath }) {
  const [activeTab, setActiveTab] = useState('home'); // 'home' | 'menu' | 'cart' | 'offers' | 'profile'
  const [categories, setCategories] = useState([]);
  const [rawDishes, setRawDishes] = useState([]);
  const [corners, setCorners] = useState([]);
  const [storeSettings, setStoreSettings] = useState({});
  const [menuLoading, setMenuLoading] = useState(true);
  const [menuLoadedOnce, setMenuLoadedOnce] = useState(false);
  const [menuError, setMenuError] = useState('');

  const [activeCategory, setActiveCategory] = useState(null);
  const [activeOutlet, setActiveOutlet] = useState('main');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDish, setSelectedDish] = useState(null);
  const [selectedDishPortion, setSelectedDishPortion] = useState(null);
  const [cart, setCart] = useState(() => {
    try {
      const saved = localStorage.getItem('smm-taj-cart-v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });
  const [orders, setOrders] = useState([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [favorites, setFavorites] = useState(() => {
    try {
      const saved = localStorage.getItem('smm-taj-favs-v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });
  const [toastMessage, setToastMessage] = useState('');

  // Kitchen Working Status state: 'open' | 'rush' | 'closed'
  const [statusMode, setStatusMode] = useState('open');
  const [rushRemainingSeconds, setRushRemainingSeconds] = useState(0);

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
  const initialAvatarState = useMemo(() => loadSavedAvatarState(), []);
  const [avatarGender, setAvatarGender] = useState(initialAvatarState.gender);
  const [activeAvatar, setActiveAvatar] = useState(initialAvatarState.avatar);
  const [settings, setSettings] = useState(() => loadSavedPrefsState());

  // Customer Saved Addresses
  const [savedAddresses, setSavedAddresses] = useState([]);
  const [selectedAddressId, setSelectedAddressId] = useState(null);

  // Modals
  const [categoryExplorerOpen, setCategoryExplorerOpen] = useState(false);
  const [trackModalOpen, setTrackModalOpen] = useState(false);
  const [myOrdersModalOpen, setMyOrdersModalOpen] = useState(false);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [addressModalOpen, setAddressModalOpen] = useState(false);
  const [deleteAccountModalOpen, setDeleteAccountModalOpen] = useState(false);
  const [addressPickerFromCart, setAddressPickerFromCart] = useState(false);
  const [editingAddress, setEditingAddress] = useState(null);
  const [resumeCheckoutNonce, setResumeCheckoutNonce] = useState(0);
  const pendingCheckoutRef = useRef({ returnToCheckout: false, reopenOnCancel: false });

  const mainRef = useRef(null);

  const hydratedCorners = useMemo(() => {
    if (!Array.isArray(corners) || corners.length === 0) return [];
    const withCfg = applyCornerDistanceConfigsMap(corners, storeSettings?.cornerDistanceConfigs);
    return withCfg
      .map((c, idx) => {
        const norm = normalizeCornerRecord(c);
        if (!norm || !norm.id) return null;
        const fallbackImg =
          corners[idx]?.image ||
          corners.find((orig) => String(orig?.id || '').trim().toLowerCase() === norm.id)?.image ||
          '';
        return {
          ...norm,
          image: fallbackImg || norm.image || '',
        };
      })
      .filter(Boolean);
  }, [corners, storeSettings?.cornerDistanceConfigs]);

  const cornersMap = useMemo(() => {
    const map = new Map();
    for (const c of hydratedCorners) {
      if (c?.id) map.set(String(c.id).trim().toLowerCase(), c);
    }
    return map;
  }, [hydratedCorners]);

  const menuItems = useMemo(() => {
    return rawDishes.map((dish) => {
      const avail = computeDishAvailability(dish, storeSettings, cornersMap);
      const cMeta = dish.cornerId ? cornersMap.get(String(dish.cornerId).trim().toLowerCase()) : null;
      return {
        ...dish,
        inStockNow: avail.inStockNow,
        stockReason: avail.reason,
        cornerName: cMeta?.name || null,
        cornerType: cMeta?.cornerType || null,
      };
    });
  }, [rawDishes, storeSettings, cornersMap]);

  const cornerCategoryKeys = useMemo(
    () => getCornerCategoryKeysSet(categories),
    [categories]
  );

  // Strict Main Menu vs Outside Corner Menu isolation
  const mainMenuItems = useMemo(() => {
    return menuItems.filter((dish) => !isCornerOwnedDish(dish, cornerCategoryKeys));
  }, [menuItems, cornerCategoryKeys]);

  const mainCategories = useMemo(() => {
    return categories.filter((cat) => {
      if (isCornerOwnedCategory(cat)) return false;
      if (isComboCategory(cat)) {
        return mainMenuItems.some((d) => {
          const catSlug = String(cat.slug || cat.id || '').trim().toLowerCase();
          const dCat = String(d.category || '').trim().toLowerCase();
          const dCatNameSlug = String(d.categoryName || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '-');
          return dCat === catSlug || d.category === cat.id || dCatNameSlug === catSlug;
        });
      }
      return true;
    });
  }, [categories, mainMenuItems]);

  const outletCorners = useMemo(() => {
    return hydratedCorners.filter((c) => {
      if (!c?.id || c.isEnabledByKitchen === false) return false;
      const cid = String(c.id).trim().toLowerCase();
      return (
        menuItems.some((d) => String(d.cornerId || '').trim().toLowerCase() === cid) ||
        categories.some((cat) => String(cat.cornerId || cat.corner_id || '').trim().toLowerCase() === cid)
      );
    });
  }, [hydratedCorners, menuItems, categories]);

  const resolvedOutlet = useMemo(() => {
    if (activeOutlet === 'main') return 'main';
    const norm = String(activeOutlet).trim().toLowerCase();
    const match = outletCorners.find((c) => String(c.id).trim().toLowerCase() === norm);
    return match ? match.id : 'main';
  }, [activeOutlet, outletCorners]);

  const activeCornerObj = useMemo(() => {
    if (resolvedOutlet === 'main') return null;
    return cornersMap.get(String(resolvedOutlet).trim().toLowerCase()) || null;
  }, [resolvedOutlet, cornersMap]);

  const outletMenuItems = useMemo(() => {
    if (resolvedOutlet === 'main') return mainMenuItems;
    const targetCid = String(resolvedOutlet).trim().toLowerCase();
    const cornerCatIds = new Set();
    for (const cat of categories) {
      if (String(cat.cornerId || cat.corner_id || '').trim().toLowerCase() === targetCid) {
        [cat.id, cat.dbId, cat.slug, cat.name].forEach((k) => {
          const clean = String(k || '').trim().toLowerCase();
          if (clean) cornerCatIds.add(clean);
        });
      }
    }
    return menuItems.filter((dish) => {
      const dCid = String(dish.cornerId || dish.corner_id || '').trim().toLowerCase();
      if (dCid) return dCid === targetCid;
      const dCat = String(dish.category || '').trim().toLowerCase();
      return Boolean(dCat && cornerCatIds.has(dCat));
    });
  }, [resolvedOutlet, mainMenuItems, menuItems, categories]);

  const outletCategories = useMemo(() => {
    if (resolvedOutlet === 'main') return mainCategories;
    const targetCid = String(resolvedOutlet).trim().toLowerCase();
    const activeCatSet = new Set(outletMenuItems.map((d) => String(d.category || '').trim().toLowerCase()));
    return categories.filter((cat) => {
      const catCid = String(cat.cornerId || cat.corner_id || '').trim().toLowerCase();
      if (catCid === targetCid) return true;
      const slug = String(cat.slug || cat.id || '').trim().toLowerCase();
      return !catCid && activeCatSet.has(slug);
    });
  }, [resolvedOutlet, mainCategories, categories, outletMenuItems]);

  const handleSelectOutlet = useCallback((outletId) => {
    setActiveOutlet(outletId || 'main');
    setActiveCategory(null);
  }, []);

  const selectedBranch = useMemo(() => resolveStoreBranch(storeSettings), [storeSettings]);
  const addressPickerZone = useMemo(() => {
    const fallback = {
      lat: selectedBranch.lat,
      lng: selectedBranch.lng,
      radiusKm: selectedBranch.deliveryRadiusKm,
      originLabel: '',
    };
    if (!cart.length || (activeTab !== 'cart' && !addressPickerFromCart)) {
      return fallback;
    }
    const evalItems = cart.map((entry) => ({
      id: entry.dish?.id,
      name: entry.dish?.name,
      price: entry.unitPrice,
      quantity: entry.quantity,
      cornerId: entry.dish?.cornerId || null,
      cornerType: entry.dish?.cornerType || null,
    }));
    const distEval = resolveOrderDistanceAndRules({
      items: evalItems,
      cornersMap,
      storeSettings,
      anchorCoords: { lat: selectedBranch.lat, lng: selectedBranch.lng },
    });
    if (distEval.orderScope !== 'outside_only') {
      return fallback;
    }
    const entries = Object.values(distEval.perCorner || {});
    if (entries.length === 1) {
      const entry = entries[0];
      const cornerObj = cornersMap.get(entry.cornerId);
      const hasCustom = Boolean(
        entry.hasCustomCoords &&
          Number.isFinite(Number(cornerObj?.lat)) &&
          Number.isFinite(Number(cornerObj?.lng))
      );
      return {
        lat: hasCustom ? Number(cornerObj.lat) : selectedBranch.lat,
        lng: hasCustom ? Number(cornerObj.lng) : selectedBranch.lng,
        radiusKm: Number(entry.maxRadiusKm) || selectedBranch.deliveryRadiusKm,
        originLabel: hasCustom ? (cornerObj?.name || entry.cornerName || '') : '',
      };
    }
    if (entries.length > 1 && entries.every((e) => !e.hasCustomCoords)) {
      const minRadius = Math.min(
        ...entries.map((e) => Number(e.maxRadiusKm) || selectedBranch.deliveryRadiusKm)
      );
      return {
        lat: selectedBranch.lat,
        lng: selectedBranch.lng,
        radiusKm: minRadius,
        originLabel: '',
      };
    }
    return fallback;
  }, [
    cart,
    activeTab,
    addressPickerFromCart,
    cornersMap,
    storeSettings,
    selectedBranch.lat,
    selectedBranch.lng,
    selectedBranch.deliveryRadiusKm,
  ]);
  const points = useMemo(() => computeLoyaltyPoints(orders), [orders]);

  const selectedAddress = useMemo(() => {
    if (!savedAddresses.length) return null;
    return savedAddresses.find((a) => a.id === selectedAddressId) ||
      savedAddresses.find((a) => a.isDefault) ||
      savedAddresses[0];
  }, [savedAddresses, selectedAddressId]);

  const showToast = useCallback((msg) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? '' : curr));
    }, 2600);
  }, []);

  const refreshTrackedOrders = useCallback(async (userOverride = undefined) => {
    const targetUser = userOverride !== undefined ? userOverride : authUser;
    const lookups = loadTrackedOrderLookups();
    if (lookups.length === 0 && !targetUser) {
      setOrders([]);
      return;
    }
    setOrdersLoading(true);
    try {
      const liveOrders = await syncCustomerOrders({ user: targetUser, lookups });
      if (Array.isArray(liveOrders)) {
        setOrders(liveOrders);
      }
    } catch {}
    setOrdersLoading(false);
  }, [authUser]);

  const refreshAddresses = useCallback(async (userOverride = undefined, phoneOverride = undefined) => {
    const targetUser = userOverride !== undefined ? userOverride : authUser;
    const targetPhone = phoneOverride !== undefined ? phoneOverride : userPhone;
    try {
      const list = await loadCustomerAddresses({
        user: targetUser,
        phone: targetPhone || 'guest',
      });
      setSavedAddresses(list);
    } catch {}
  }, [authUser, userPhone]);

  const applySettingsStatus = useCallback((cfg) => {
    if (!cfg || Object.keys(cfg).length === 0) return;
    setStoreSettings(cfg);
    const liveMode = resolveStoreStatusMode(cfg);
    const normalized = liveMode === 'busy' ? 'rush' : liveMode;
    setStatusMode(normalized);
    if (normalized === 'rush' && Number(cfg.pauseUntil) > Date.now()) {
      setRushRemainingSeconds(Math.max(1, Math.ceil((Number(cfg.pauseUntil) - Date.now()) / 1000)));
    } else if (normalized !== 'rush') {
      setRushRemainingSeconds(0);
    }
  }, []);

  const refreshLiveMenu = useCallback(async (bypassCache = false) => {
    if (!menuLoadedOnce) setMenuLoading(true);
    setMenuError('');
    try {
      const data = await fetchPublicMenu({ bypassCache });
      setRawDishes(Array.isArray(data?.dishes) ? data.dishes : []);
      setCategories(Array.isArray(data?.categories) ? data.categories : []);
      setCorners(Array.isArray(data?.corners) ? data.corners : []);
      if (data?.settings && Object.keys(data.settings).length > 0) {
        applySettingsStatus(data.settings);
      }
      setMenuLoadedOnce(true);
    } catch (err) {
      setMenuError(err?.message || 'Unable to reach SMM Taj Imperia kitchen menu. Tap Retry.');
    } finally {
      setMenuLoading(false);
    }
  }, [applySettingsStatus, menuLoadedOnce]);

  const refreshLiveSettings = useCallback(async () => {
    try {
      const liveCfg = await fetchStoreSettings({ bypassCache: true });
      if (liveCfg && Object.keys(liveCfg).length > 0) {
        applySettingsStatus(liveCfg);
        return liveCfg;
      }
    } catch {}
    return null;
  }, [applySettingsStatus]);

  // Keep cart synced with live backend prices/stock once catalog is loaded
  useEffect(() => {
    if (!menuLoadedOnce || rawDishes.length === 0) return;
    const dishMap = new Map(menuItems.map((d) => [d.id, d]));
    setCart((prev) => {
      if (prev.length === 0) return prev;
      let changed = false;
      const next = [];
      for (const entry of prev) {
        const liveDish = entry?.dish?.id ? dishMap.get(entry.dish.id) : null;
        if (!liveDish) {
          changed = true;
          continue;
        }
        const livePortion = entry.portion?.id
          ? (liveDish.portions || []).find((p) => p.id === entry.portion.id) || null
          : null;
        const portionDelta = livePortion ? Number(livePortion.delta || 0) : 0;
        let extraCost = 0;
        if (entry.ingredientQuantities && typeof entry.ingredientQuantities === 'object') {
          for (const ing of liveDish.ingredients || []) {
            const qty = Number(entry.ingredientQuantities[ing.id] ?? ing.defaultQty ?? 1);
            const base = Number(ing.defaultQty ?? 1);
            extraCost += Math.max(0, qty - base) * (Number(ing.extraPrice) || 0);
          }
        }
        const liveUnitPrice = Math.max(1, liveDish.price + portionDelta + extraCost);
        if (liveUnitPrice !== entry.unitPrice || liveDish.inStockNow !== entry.dish.inStockNow || liveDish.image !== entry.dish.image) {
          changed = true;
        }
        next.push({
          ...entry,
          dish: liveDish,
          portion: livePortion,
          unitPrice: liveUnitPrice,
        });
      }
      return changed ? next : prev;
    });
  }, [menuItems, menuLoadedOnce, rawDishes.length]);

  // Verify Cashfree redirect return at App root (works regardless of active tab)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const cfOrderId = params.get('cf_order_id') || params.get('order_id');
    const isReturn = params.get('cf_return') === '1' || params.get('payment_return') === '1';
    if (!isReturn || !cfOrderId) return;

    let cancelled = false;
    (async () => {
      showToast('Verifying online payment with Cashfree...');
      try {
        const storedTok = window.sessionStorage.getItem(`smm_cf_tok_${cfOrderId}`) || '';
        const res = await verifyCashfreePayment({ cfOrderId, trackingToken: storedTok });
        if (cancelled) return;
        if (res?.paid && res?.order) {
          const cleanId = String(res.order.id || res.orderId || '').replace(/^#/, '');
          const tok = res.trackingToken || res.order.tracking_token || storedTok;
          if (cleanId && tok) {
            saveTrackedOrderLookup(`#${cleanId}`, tok);
          }
          setCart([]);
          await refreshTrackedOrders();
          setTrackModalOpen(true);
          showToast(`Payment confirmed! Order #${cleanId} sent to kitchen.`);
        } else {
          showToast('Payment was not completed. Your tray is still saved.');
        }
      } catch (err) {
        if (!cancelled) {
          showToast(err?.message || 'Could not confirm Cashfree payment yet. Check Track Order.');
        }
      } finally {
        if (!cancelled) {
          window.history.replaceState({}, '', window.location.pathname);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [refreshTrackedOrders, showToast]);

  useEffect(() => {
    const applyAuthSession = (session) => {
      const user = session?.user || null;
      setAuthUser(user);
      if (user) {
        const meta = user.user_metadata || {};
        const display =
          meta.full_name ||
          meta.name ||
          (user.email ? user.email.split('@')[0] : 'SMM Guest');
        setIsLoggedIn(true);
        setUserName(display);
        try { localStorage.setItem('smm-taj-customer-name', display); } catch {}
        if (meta.phone) {
          const cleanPh = String(meta.phone).replace(/\D/g, '').slice(-10);
          if (cleanPh) {
            setUserPhone(cleanPh);
            try { localStorage.setItem('smm-taj-customer-phone', cleanPh); } catch {}
          }
        }
        if (meta.avatarId) {
          const matched = resolveAvatarById(meta.avatarId, meta.avatarGender);
          if (matched) {
            setActiveAvatar(matched.avatar);
            setAvatarGender(matched.gender);
            try { localStorage.setItem('smm-taj-avatar-v1', JSON.stringify(matched)); } catch {}
          }
        }
        if (meta.storefrontPrefs && typeof meta.storefrontPrefs === 'object') {
          const mergedPrefs = { ...DEFAULT_SETTINGS, ...meta.storefrontPrefs };
          setSettings(mergedPrefs);
          try { localStorage.setItem('smm-taj-prefs-v1', JSON.stringify(mergedPrefs)); } catch {}
        }
        refreshTrackedOrders(user);
        refreshAddresses(user, meta.phone || userPhone);
      } else {
        setIsLoggedIn(false);
        refreshTrackedOrders(null);
        refreshAddresses(null, userPhone);
      }
    };

    getCustomerSession().then(applyAuthSession).catch(() => {});
    const stopAuth = subscribeCustomerAuth(applyAuthSession);

    refreshLiveMenu(false);
    const stopDishes = subscribeTableRealtime('store-dishes', 'dishes', () => refreshLiveMenu(true));
    const stopCats = subscribeTableRealtime('store-cats', 'categories', () => refreshLiveMenu(true));
    const stopSettings = subscribeTableRealtime('store-settings', 'store_settings', () => refreshLiveMenu(true));
    const stopCorners = subscribeTableRealtime('store-corners', 'corners', () => refreshLiveMenu(true));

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
      stopCorners();
      clearInterval(settingsPollIv);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onVisibilityOrFocus);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      }
    };
  }, [refreshLiveMenu, refreshLiveSettings]); // eslint-disable-line react-hooks/exhaustive-deps

  // Authenticated realtime orders & addresses subscriptions
  useEffect(() => {
    if (!authUser?.id) return undefined;
    const stopOrders = subscribeTableRealtime(
      `cust-orders-${authUser.id}`,
      'orders',
      () => refreshTrackedOrders(authUser),
      `user_id=eq.${authUser.id}`
    );
    const stopAddrs = subscribeTableRealtime(
      `cust-addrs-${authUser.id}`,
      'user_addresses',
      () => refreshAddresses(authUser, userPhone),
      `user_id=eq.${authUser.id}`
    );
    return () => {
      stopOrders();
      stopAddrs();
    };
  }, [authUser, userPhone, refreshTrackedOrders, refreshAddresses]);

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
    mainRef.current?.scrollTo({ top: 0, behavior: 'instant' });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [activeTab]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('smm-taj-theme', theme);
    } catch {}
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
    }, 10000);
    return () => clearInterval(iv);
  }, [hasActiveOrder, refreshTrackedOrders]);

  const effectiveOpenTime = selectedBranch.openTime;
  const effectiveCloseTime = selectedBranch.closeTime;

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
      showToast(err?.message || 'Unable to start Google Sign-In. Check Supabase OAuth config.');
    }
  };

  const handleSignOut = async () => {
    try {
      await signOutCustomer();
    } catch {}
    setAuthUser(null);
    setIsLoggedIn(false);
    setUserName('Guest');
    try { localStorage.removeItem('smm-taj-customer-name'); } catch {}
    showToast('Signed out of SMM Taj Imperia');
    refreshTrackedOrders(null);
    refreshAddresses(null, userPhone);
  };

  const handleDeleteAccount = async ({ reason = '' } = {}) => {
    const session = await getCustomerSession();
    const accessToken = session?.access_token || '';
    if (!accessToken) {
      throw new Error('Your login session has expired. Please sign in again before deleting your account.');
    }

    const result = await deleteCustomerAccount({
      accessToken,
      reason,
      confirm: true,
    });

    try {
      await signOutCustomer({ scope: 'local' });
    } catch {}

    clearCustomerLocalState();
    setAuthUser(null);
    setIsLoggedIn(false);
    setUserName('Guest');
    setUserPhone('');
    setSavedAddresses([]);
    setSelectedAddressId(null);
    setOrders([]);
    setCart([]);
    setFavorites([]);
    setDeleteAccountModalOpen(false);
    refreshTrackedOrders(null);
    refreshAddresses(null, '');
    setTimeout(() => {
      clearCustomerLocalState();
    }, 0);
    showToast(result?.message || 'Your SMM Taj Imperia account has been permanently deleted.');
    return result;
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
    if (dish.inStockNow === false) {
      showToast(`${dish.name} is currently unavailable (${dish.stockReason || 'Sold Out'})`);
      return;
    }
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

    if (settings.soundEffects) {
      playSoftCartChime();
    }
    showToast(`Added ${dish.name} to cart`);
  };

  const handleQuickAdd = (dish) => {
    if (dish.inStockNow === false) {
      showToast(`${dish.name} is ${dish.stockReason || 'currently unavailable'}`);
      return;
    }
    const defaultPortion = dish.portions?.[0] || null;
    const spiceMatch = (dish.spiceLevels || []).find((s) => s === settings.defaultSpice);
    addToCart({
      dish,
      portion: defaultPortion,
      spiceLevel: spiceMatch || dish.spiceLevels?.[0] || settings.defaultSpice || 'Classic',
      addOns: [],
      quantity: 1,
      unitPrice: Number(dish.price || 0) + (Number(defaultPortion?.delta) || 0),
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

  const handleOpenAddAddress = useCallback((opts = {}) => {
    pendingCheckoutRef.current = {
      returnToCheckout: Boolean(opts?.returnToCheckout),
      reopenOnCancel: Boolean(opts?.reopenOnCancel),
    };
    setAddressPickerFromCart(Boolean(opts?.returnToCheckout));
    setEditingAddress(null);
    setAddressModalOpen(true);
  }, []);

  const handleOpenEditAddress = useCallback((addr, opts = {}) => {
    pendingCheckoutRef.current = {
      returnToCheckout: Boolean(opts?.returnToCheckout),
      reopenOnCancel: Boolean(opts?.reopenOnCancel),
    };
    setAddressPickerFromCart(Boolean(opts?.returnToCheckout));
    setEditingAddress(addr || null);
    setAddressModalOpen(true);
  }, []);

  const handleCloseAddressModal = useCallback(() => {
    const shouldReopen = pendingCheckoutRef.current.reopenOnCancel;
    pendingCheckoutRef.current = { returnToCheckout: false, reopenOnCancel: false };
    setAddressPickerFromCart(false);
    setAddressModalOpen(false);
    setEditingAddress(null);
    if (shouldReopen) {
      setResumeCheckoutNonce((n) => n + 1);
    }
  }, []);

  const handleSaveAddress = async (addrObj) => {
    const cleanAddrPhone = String(addrObj?.phone || '').replace(/\D/g, '').slice(-10);
    const effectivePhone = userPhone || cleanAddrPhone || 'guest';
    const next = await saveCustomerAddressRecord({
      user: authUser,
      phone: effectivePhone,
      addrObj: {
        ...addrObj,
        storeLat: selectedBranch.lat,
        storeLng: selectedBranch.lng,
      },
    });
    setSavedAddresses(next);
    if (next[0]?.id) setSelectedAddressId(next[0].id);

    if ((!userPhone || !/^[6-9]\d{9}$/.test(userPhone)) && /^[6-9]\d{9}$/.test(cleanAddrPhone)) {
      setUserPhone(cleanAddrPhone);
      try { localStorage.setItem('smm-taj-customer-phone', cleanAddrPhone); } catch {}
      if (authUser) {
        updateCustomerMetadata({ phone: cleanAddrPhone });
      }
    }
    const cleanAddrName = String(addrObj?.name || '').trim();
    if ((!userName || userName === 'Guest') && cleanAddrName.length >= 2) {
      setUserName(cleanAddrName);
      try { localStorage.setItem('smm-taj-customer-name', cleanAddrName); } catch {}
      if (authUser) {
        updateCustomerMetadata({ full_name: cleanAddrName });
      }
    }

    const shouldResumeCheckout = pendingCheckoutRef.current.returnToCheckout;
    pendingCheckoutRef.current = { returnToCheckout: false, reopenOnCancel: false };
    setAddressPickerFromCart(false);
    if (shouldResumeCheckout) {
      setResumeCheckoutNonce((n) => n + 1);
    }

    showToast(`Saved "${formatAddressTagLabel(addrObj.label || addrObj.tag || 'Home')}" address`);
    return next;
  };

  const handleDeleteAddress = async (addressId) => {
    const next = await deleteCustomerAddressRecord({
      user: authUser,
      phone: userPhone || 'guest',
      addressId,
    });
    setSavedAddresses(next);
    if (selectedAddressId === addressId) {
      setSelectedAddressId(next[0]?.id || null);
    }
    showToast('Address removed');
  };

  const handleSetDefaultAddress = async (addressId) => {
    const next = await setDefaultCustomerAddressRecord({
      user: authUser,
      phone: userPhone || 'guest',
      addressId,
    });
    setSavedAddresses(next);
    setSelectedAddressId(addressId);
    showToast('Default delivery address updated');
  };

  const handleReorder = (ord) => {
    const rawItems = Array.isArray(ord.rawItems) ? ord.rawItems : [];
    let addedCount = 0;
    let skippedCount = 0;

    if (rawItems.length > 0) {
      for (const item of rawItems) {
        const dish = menuItems.find((m) => m.id === item?.id || m.name === item?.name);
        if (!dish || dish.inStockNow === false) {
          skippedCount += 1;
          continue;
        }
        const portion = item.portionId
          ? (dish.portions || []).find((p) => p.id === item.portionId) || dish.portions?.[0] || null
          : dish.portions?.[0] || null;
        const unitPrice = dish.price + (portion ? Number(portion.delta || 0) : 0);
        addToCart({
          dish,
          portion,
          spiceLevel: item.spiceLevel || item.spice || dish.spiceLevels?.[0] || 'Classic',
          addOns: [],
          quantity: Math.max(1, Number(item.quantity ?? item.qty ?? 1) || 1),
          unitPrice,
        });
        addedCount += 1;
      }
    } else {
      for (const id of ord.itemIds || []) {
        const dish = menuItems.find((m) => m.id === id);
        if (!dish || dish.inStockNow === false) {
          skippedCount += 1;
          continue;
        }
        handleQuickAdd(dish);
        addedCount += 1;
      }
    }

    if (addedCount === 0) {
      showToast('Those items are currently unavailable on the menu.');
      return;
    }
    if (skippedCount > 0) {
      showToast(`Added ${addedCount} items (${skippedCount} currently unavailable)`);
    }
    setActiveTab('cart');
  };

  const handleSelectItemById = (itemId) => {
    const found = menuItems.find((i) => i.id === itemId);
    if (found) {
      setSelectedDish(found);
      setSelectedDishPortion(null);
    }
  };

  const handleUpdateCustomerName = (nameVal) => {
    const clean = String(nameVal || '');
    setUserName(clean || 'Guest');
    try { localStorage.setItem('smm-taj-customer-name', clean || 'Guest'); } catch {}
    if (authUser && clean.trim().length >= 2) {
      updateCustomerMetadata({ full_name: clean.trim() });
    }
  };

  const handleUpdatePhone = (phoneVal) => {
    const clean = String(phoneVal || '').replace(/\D/g, '').slice(-10);
    setUserPhone(clean);
    try { localStorage.setItem('smm-taj-customer-phone', clean); } catch {}
    if (authUser && /^[6-9]\d{9}$/.test(clean)) {
      updateCustomerMetadata({ phone: clean });
    }
    refreshAddresses(authUser, clean);
  };

  const handleUpdatePrefs = (patch) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try { localStorage.setItem('smm-taj-prefs-v1', JSON.stringify(next)); } catch {}
      if (authUser) {
        updateCustomerMetadata({ storefrontPrefs: next });
      }
      return next;
    });
    showToast('Preferences saved');
  };

  const handleSelectAvatar = (av, gender) => {
    setActiveAvatar(av);
    setAvatarGender(gender);
    try { localStorage.setItem('smm-taj-avatar-v1', JSON.stringify({ avatar: av, gender })); } catch {}
    if (authUser && av?.id) {
      updateCustomerMetadata({ avatarId: av.id, avatarGender: gender });
    }
    showToast(`Avatar updated to ${av.label}`);
  };

  const upsellItems = useMemo(() => {
    const inCartIds = new Set(cart.map((c) => c.dish.id));
    return mainMenuItems
      .filter(
        (i) =>
          i.inStockNow !== false &&
          !inCartIds.has(i.id) &&
          (i.category === 'desserts' || i.category === 'coolers')
      )
      .slice(0, 2);
  }, [cart, mainMenuItems]);

  return (
    <AppShell>
      {/* Rush / Closed Top Working Status Banner */}
      <StoreStatusBanner
        statusMode={statusMode}
        rushRemainingSeconds={rushRemainingSeconds}
        openTime={effectiveOpenTime}
        closeTime={effectiveCloseTime}
        closedReason={storeSettings.storeClosedReason}
        pauseReason={storeSettings.pauseReason}
      />

      {/* Top Navigation Bar */}
      <TopBar
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        onOpenCategories={() => setCategoryExplorerOpen(true)}
        onOpenTrack={() => setTrackModalOpen(true)}
        onOpenOrdersModal={() => setMyOrdersModalOpen(true)}
        hasActiveOrder={hasActiveOrder}
        orders={orders}
        storeSettings={storeSettings}
        cartCount={cartCount}
        cartTotal={cartTotal}
        selectedBranch={selectedBranch}
        selectedAddress={selectedAddress}
        savedAddressesCount={savedAddresses.length}
        onOpenAddressModal={handleOpenAddAddress}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onSelectItemById={handleSelectItemById}
        isLoggedIn={isLoggedIn}
        authUser={authUser}
        userName={userName}
        userPhone={userPhone}
        activeAvatar={activeAvatar}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        statusMode={statusMode}
        rushRemainingSeconds={rushRemainingSeconds}
        openTime={effectiveOpenTime}
        closeTime={effectiveCloseTime}
        onCycleStatusMode={handleRefreshKitchenStatus}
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
              items={mainMenuItems}
              loading={menuLoading}
              storeSettings={storeSettings}
              statusMode={statusMode}
              rushRemainingSeconds={rushRemainingSeconds}
              openTime={effectiveOpenTime}
              closeTime={effectiveCloseTime}
              onOrderFeatured={(id) => {
                const match = mainMenuItems.find((m) => m.id === id) || mainMenuItems[0];
                if (match) {
                  setSelectedDish(match);
                  setSelectedDishPortion(null);
                }
              }}
              onExploreMenu={() => {
                document
                  .getElementById('home-menu-section')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            />

            <div id="home-menu-section" className="scroll-mt-20">
              <MenuPage
                items={outletMenuItems}
                categories={outletCategories}
                outletCorners={outletCorners}
                activeOutlet={resolvedOutlet}
                onSelectOutlet={handleSelectOutlet}
                orders={orders}
                loading={menuLoading}
                error={menuError}
                onRetryMenu={() => refreshLiveMenu(true)}
                cart={cart}
                activeCategory={activeCategory}
                onSelectCategory={setActiveCategory}
                onOpenCategoriesModal={() => setCategoryExplorerOpen(true)}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                onSelectDish={(dish, portion = null) => {
                  setSelectedDish(dish);
                  setSelectedDishPortion(portion);
                }}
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
              storeSettings={storeSettings}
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
            items={outletMenuItems}
            categories={outletCategories}
            outletCorners={outletCorners}
            activeOutlet={resolvedOutlet}
            onSelectOutlet={handleSelectOutlet}
            orders={orders}
            loading={menuLoading}
            error={menuError}
            onRetryMenu={() => refreshLiveMenu(true)}
            cart={cart}
            activeCategory={activeCategory}
            onSelectCategory={setActiveCategory}
            onOpenCategoriesModal={() => setCategoryExplorerOpen(true)}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onSelectDish={(dish, portion = null) => {
              setSelectedDish(dish);
              setSelectedDishPortion(portion);
            }}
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
            corners={hydratedCorners}
            authUser={authUser}
            userName={userName}
            userPhone={userPhone}
            savedAddresses={savedAddresses}
            selectedAddress={selectedAddress}
            onSaveAddress={handleSaveAddress}
            onSelectAddress={(addr) => setSelectedAddressId(addr.id)}
            onOpenAddressModal={handleOpenAddAddress}
            onEditAddressModal={handleOpenEditAddress}
            resumeCheckoutNonce={resumeCheckoutNonce}
            onNotify={showToast}
            onRefreshSettings={refreshLiveSettings}
            activeOrdersCount={orders.filter((o) => !['Delivered', 'Cancelled', 'Undelivered'].includes(o.status)).length}
            includeCutlery={settings.includeCutlery}
            onUpdateCustomerName={handleUpdateCustomerName}
            onUpdatePhone={handleUpdatePhone}
            upsellItems={upsellItems}
            statusMode={statusMode}
            rushRemainingSeconds={rushRemainingSeconds}
            openTime={effectiveOpenTime}
            onUpdateQty={handleUpdateQty}
            onRemoveItem={handleRemoveItem}
            onQuickAdd={handleQuickAdd}
            onClearCart={() => setCart([])}
            onBrowseMenu={() => setActiveTab('menu')}
            onOrderCreated={(newOrd) => {
              setOrders((prev) => [newOrd, ...prev.filter((p) => p.id !== newOrd.id)]);
              refreshTrackedOrders();
            }}
            onOpenTrack={() => setTrackModalOpen(true)}
          />
        )}

        {activeTab === 'offers' && (
          <OffersPage
            points={points}
            orders={orders}
            storeSettings={storeSettings}
            corners={hydratedCorners}
            onApplyCodeInCart={(code) => {
              try { localStorage.setItem('smm-taj-pending-promo', code); } catch {}
              setActiveTab('cart');
              showToast(`Selected code ${code} for your tray`);
            }}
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
            onOpenDeleteAccount={() => setDeleteAccountModalOpen(true)}
            userName={userName}
            userPhone={userPhone}
            onUpdateCustomerName={handleUpdateCustomerName}
            onUpdatePhone={handleUpdatePhone}
            activeAvatar={activeAvatar}
            onOpenAvatarPicker={() => setAvatarPickerOpen(true)}
            orders={orders}
            favorites={favorites}
            onToggleFavorite={handleToggleFavorite}
            onQuickAdd={handleQuickAdd}
            onOpenOrdersModal={() => setMyOrdersModalOpen(true)}
            onOpenTrackModal={() => setTrackModalOpen(true)}
            onOpenOffers={() => setActiveTab('offers')}
            selectedBranch={selectedBranch}
            savedAddresses={savedAddresses}
            selectedAddress={selectedAddress}
            onSelectAddress={(addr) => {
              setSelectedAddressId(addr.id);
              showToast(`Active address: ${formatAddressTagLabel(addr.label || addr.tag) || addr.address}`);
            }}
            onSaveAddress={handleSaveAddress}
            onOpenAddressModal={handleOpenAddAddress}
            onEditAddressModal={handleOpenEditAddress}
            onDeleteAddress={handleDeleteAddress}
            onSetDefaultAddress={handleSetDefaultAddress}
            settings={settings}
            onUpdateSettings={handleUpdatePrefs}
            theme={theme}
            onSelectTheme={handleSelectTheme}
            statusMode={statusMode}
            openTime={effectiveOpenTime}
            closeTime={effectiveCloseTime}
            storeSettings={storeSettings}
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
        storeSettings={storeSettings}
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
          initialPortion={selectedDishPortion}
          defaultSpice={settings.defaultSpice}
          isFavorite={favorites.includes(selectedDish.id)}
          onToggleFavorite={handleToggleFavorite}
          onClose={() => {
            setSelectedDish(null);
            setSelectedDishPortion(null);
          }}
          onAddToCart={addToCart}
        />
      )}

      <CategoryExplorerModal
        open={categoryExplorerOpen}
        categories={outletCategories}
        items={outletMenuItems}
        activeCategory={activeCategory}
        mainCornerImage={activeCornerObj?.image || selectedBranch.mainCornerImage}
        outletLabel={activeCornerObj?.name || 'SMM Taj Imperia'}
        onSelectCategory={(cat) => {
          setActiveCategory(cat);
          setActiveTab('menu');
        }}
        onClose={() => setCategoryExplorerOpen(false)}
      />

      <TrackOrderModal
        open={trackModalOpen}
        orders={orders}
        storeSettings={storeSettings}
        onRefresh={() => refreshTrackedOrders()}
        onClose={() => setTrackModalOpen(false)}
        onViewMyOrders={() => setMyOrdersModalOpen(true)}
        onBrowseMenu={() => setActiveTab('menu')}
        onLookupOrder={async (orderIdInput, tokenInput) => {
          saveTrackedOrderLookup(orderIdInput, tokenInput);
          await refreshTrackedOrders();
        }}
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
        loading={ordersLoading}
        onClose={() => setMyOrdersModalOpen(false)}
        onReorder={handleReorder}
        onTrackOrder={() => setTrackModalOpen(true)}
        onExploreMenu={() => setActiveTab('menu')}
      />

      <AvatarPickerModal
        open={avatarPickerOpen}
        currentAvatar={activeAvatar}
        currentGender={avatarGender}
        onSelectAvatar={handleSelectAvatar}
        onClose={() => setAvatarPickerOpen(false)}
      />

      <AddressPickerModal
        open={addressModalOpen}
        initialAddress={editingAddress}
        storeLat={addressPickerZone.lat}
        storeLng={addressPickerZone.lng}
        radiusKm={addressPickerZone.radiusKm}
        originLabel={addressPickerZone.originLabel}
        defaultName={userName}
        defaultPhone={userPhone}
        hasExistingAddresses={savedAddresses.length > 0}
        onSave={handleSaveAddress}
        onClose={handleCloseAddressModal}
        onNotify={showToast}
      />
      <DeleteAccountModal
        open={deleteAccountModalOpen}
        userEmail={authUser?.email || ''}
        userName={userName}
        onConfirmDelete={handleDeleteAccount}
        onClose={() => setDeleteAccountModalOpen(false)}
      />
    </AppShell>
  );
}
