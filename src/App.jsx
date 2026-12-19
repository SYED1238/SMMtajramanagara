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
  getStoreClosedDisplayInfo,
  getMaintenanceState,
  resolveStoreBranch,
  resolveOrderDistanceAndRules,
  normalizeCornerRecord,
  applyCornerDistanceConfigsMap,
  applyCornerPrepTimesMap,
  normalizePortionVariants,
  resolveDishPortion,
  stripHalfFullFromDishName,
  resolveDishDetailPresentation,
  computeLoyaltyPoints,
  loadTrackedOrderLookups,
  saveTrackedOrderLookup,
  syncCustomerOrders,
  cancelGuestOrder,
  verifyCashfreePayment,
  createMidDeliveryCashfreeOrder,
  launchCashfreeMidDeliveryCheckout,
  applyMidDeliveryPaymentToOrderList,
  loadPendingOnlineOrderDraft,
  clearPendingOnlineOrderDraft,
  normalizeOrderFromDb,
  isOrderPaidOnline,
  canPayOrderMidDelivery,
  getOrderNumericTotal,
  loadCustomerAddresses,
  healCustomerAddressesRoadDistances,
  saveCustomerAddressRecord,
  deleteCustomerAddressRecord,
  setDefaultCustomerAddressRecord,
  formatAddressTagLabel,
  deleteCustomerAccount,
  clearCustomerLocalState,
} from './services/dataService';
import {
  subscribeTableRealtime,
  subscribeKitchenStockSync,
  getCustomerSession,
  subscribeCustomerAuth,
  signInWithGoogle,
  signOutCustomer,
  updateCustomerMetadata,
} from './services/supabaseClient';
import { applyKitchenStockPatchToList } from '../api/_dineIn.js';
import { syncActivePushSubscriptionForOrder } from '../notificationService.js';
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
import { CornersExplorerModal } from './components/CornersExplorerModal';
import { TrackOrderModal } from './components/TrackOrderModal';
import { MyOrdersModal } from './components/MyOrdersModal';
import { AvatarPickerModal } from './components/AvatarPickerModal';
import { AddressPickerModal } from './components/AddressPickerModal';
import { DeleteAccountModal } from './components/DeleteAccountModal';
import { syncPageScrollLock } from './utils/scrollLock';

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

const WEEKLY_WELCOME_EMAIL_STORAGE_KEY = 'smm_taj_weekly_welcome_email_map';
const WEEKLY_WELCOME_EMAIL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const welcomeEmailInFlight = new Set();

async function triggerWeeklyWelcomeEmail(session) {
  try {
    const accessToken = session?.access_token;
    const email = String(session?.user?.email || '').trim().toLowerCase();
    if (
      !accessToken ||
      !email ||
      email === 'foodie.google@gmail.com' ||
      email === 'customer@smmtajimperia.com' ||
      email === 'customer@smmtaj.com' ||
      email === 'guest@smmtajimperia.foodbliz.in'
    ) {
      return;
    }
    if (welcomeEmailInFlight.has(email)) return;

    const now = Date.now();
    let cacheMap = {};
    try {
      cacheMap = JSON.parse(localStorage.getItem(WEEKLY_WELCOME_EMAIL_STORAGE_KEY) || '{}') || {};
    } catch {
      cacheMap = {};
    }
    const lastCheckedAt = Number(cacheMap[email] || 0);
    if (lastCheckedAt > 0 && (now - lastCheckedAt) < WEEKLY_WELCOME_EMAIL_COOLDOWN_MS) {
      return;
    }

    welcomeEmailInFlight.add(email);
    try {
      const resp = await fetch('/api/customer-email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify({ action: 'send_welcome' })
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data?.sent || data?.throttled) {
          cacheMap[email] = now;
          try {
            localStorage.setItem(WEEKLY_WELCOME_EMAIL_STORAGE_KEY, JSON.stringify(cacheMap));
          } catch {}
        }
      }
    } finally {
      welcomeEmailInFlight.delete(email);
    }
  } catch {}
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
  const muteDishesSyncUntilRef = useRef(0);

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
  const [statusMode, setStatusMode] = useState(() => (getMaintenanceState().active ? 'closed' : 'open'));
  const [rushRemainingSeconds, setRushRemainingSeconds] = useState(0);
  const [closedTickMs, setClosedTickMs] = useState(() => Date.now());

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
  const [cornersExplorerOpen, setCornersExplorerOpen] = useState(false);
  const [trackModalOpen, setTrackModalOpen] = useState(false);
  const [preferredTrackOrderId, setPreferredTrackOrderId] = useState(null);
  const [trackingDeepLinkLoading, setTrackingDeepLinkLoading] = useState(false);
  const trackingDeepLinkReqRef = useRef(0);
  const [myOrdersModalOpen, setMyOrdersModalOpen] = useState(false);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [addressModalOpen, setAddressModalOpen] = useState(false);
  const [deleteAccountModalOpen, setDeleteAccountModalOpen] = useState(false);
  const [midPayLoadingOrderId, setMidPayLoadingOrderId] = useState(null);
  const midPayRecoveryTimerRef = useRef(null);
  const isMidPayRedirectingRef = useRef(false);
  const onlinePayRecoveryTimerRef = useRef(null);
  const isRecoveringOnlinePayRef = useRef(false);
  const lastOnlineRecoveryCheckAtRef = useRef(0);
  const forceOnlineRecoveryPollerRef = useRef(false);
  const [addressPickerFromCart, setAddressPickerFromCart] = useState(false);
  const [editingAddress, setEditingAddress] = useState(null);
  const [resumeCheckoutNonce, setResumeCheckoutNonce] = useState(0);
  const pendingCheckoutRef = useRef({ returnToCheckout: false, reopenOnCancel: false });

  const mainRef = useRef(null);

  const hydratedCorners = useMemo(() => {
    if (!Array.isArray(corners) || corners.length === 0) return [];
    const withCfg = applyCornerDistanceConfigsMap(corners, storeSettings?.cornerDistanceConfigs);
    const withPrep = applyCornerPrepTimesMap(withCfg, storeSettings?.cornerPrepTimes);
    return withPrep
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
  }, [corners, storeSettings?.cornerDistanceConfigs, storeSettings?.cornerPrepTimes]);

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

  const branchAnchorRef = useRef({ lat: 12.7214574, lng: 77.2829333 });
  const selectedBranch = useMemo(() => resolveStoreBranch(storeSettings), [storeSettings]);
  branchAnchorRef.current = { lat: selectedBranch.lat, lng: selectedBranch.lng };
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
      healCustomerAddressesRoadDistances({
        user: targetUser,
        phone: targetPhone || 'guest',
        addresses: list,
        anchorLat: branchAnchorRef.current.lat,
        anchorLng: branchAnchorRef.current.lng,
      })
        .then((healed) => {
          if (healed?.updated && Array.isArray(healed.addresses)) {
            setSavedAddresses(healed.addresses);
          }
        })
        .catch(() => {});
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
        const pv = normalizePortionVariants(liveDish.portionVariants ?? liveDish.portion_variants);
        let livePortion = null;
        let baseDishPrice = liveDish.price;
        if (pv && pv.enabled) {
          const reqKey = entry.portion?.key || entry.portion?.id || '';
          const matchedP = resolveDishPortion(liveDish, reqKey, '', { preferInStock: false })?.portion || pv.portions[1];
          livePortion = matchedP ? { ...matchedP, id: matchedP.key, isUnifiedPortion: true } : null;
          baseDishPrice = matchedP ? Number(matchedP.price || liveDish.price) : liveDish.price;
        } else {
          livePortion = entry.portion?.id
            ? (liveDish.portions || []).find((p) => p.id === entry.portion.id) || null
            : null;
          baseDishPrice = liveDish.price + (livePortion ? Number(livePortion.delta || 0) : 0);
        }
        let extraCost = 0;
        if (entry.ingredientQuantities && typeof entry.ingredientQuantities === 'object') {
          for (const ing of liveDish.ingredients || []) {
            const qty = Number(entry.ingredientQuantities[ing.id] ?? ing.defaultQty ?? 1);
            const base = Number(ing.defaultQty ?? 1);
            extraCost += Math.max(0, qty - base) * (Number(ing.extraPrice) || 0);
          }
        }
        const liveUnitPrice = Math.max(1, baseDishPrice + extraCost);
        if (
          liveUnitPrice !== entry.unitPrice ||
          liveDish.inStockNow !== entry.dish.inStockNow ||
          liveDish.image !== entry.dish.image ||
          Boolean(livePortion?.inStock === false) !== Boolean(entry.portion?.inStock === false)
        ) {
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

  const clearPendingMidPayMeta = useCallback(() => {
    try {
      window.sessionStorage.removeItem('smm_pending_mid_pay');
      window.localStorage.removeItem('smm_pending_mid_pay');
    } catch {}
  }, []);

  const finalizeMidDeliveryPayment = useCallback(async (serverOrder, fallbackOrderId = null) => {
    if (midPayRecoveryTimerRef.current) {
      clearInterval(midPayRecoveryTimerRef.current);
      midPayRecoveryTimerRef.current = null;
    }
    clearPendingMidPayMeta();
    const rawOrdId = serverOrder?.id || fallbackOrderId || '';
    const cleanId = String(rawOrdId).replace(/^#/, '');
    const tok = serverOrder?.tracking_token || serverOrder?.trackingToken || '';
    if (cleanId && tok) {
      saveTrackedOrderLookup(`#${cleanId}`, tok);
    }
    setOrders((prev) => applyMidDeliveryPaymentToOrderList(prev, serverOrder, rawOrdId));
    setMidPayLoadingOrderId(null);
    isMidPayRedirectingRef.current = false;
    await refreshTrackedOrders();
    setTrackModalOpen(true);
    showToast('✅ Paid Online! ₹0 to collect at delivery — rider & kitchen updated live!');
  }, [clearPendingMidPayMeta, refreshTrackedOrders, showToast]);

  const handlePayMidDelivery = useCallback(async (order) => {
    if (!order || midPayLoadingOrderId) return;
    if (!canPayOrderMidDelivery(order)) {
      showToast(isOrderPaidOnline(order) ? '✅ This order is already paid online!' : 'This order can no longer be paid online.');
      return;
    }
    const ordId = String(order.rawId || order.id || '').trim();
    const cleanId = ordId.replace(/^#/, '');
    setMidPayLoadingOrderId(cleanId || ordId);
    isMidPayRedirectingRef.current = false;

    const resetLoading = () => {
      setMidPayLoadingOrderId(null);
      isMidPayRedirectingRef.current = false;
    };

    try {
      const lookups = loadTrackedOrderLookups();
      const matchedLookup = lookups.find((l) => String(l.orderId || '').replace(/^#/, '') === cleanId);
      const trackingToken = order.trackingToken || order.tracking_token || matchedLookup?.trackingToken || '';
      const returnUrl = `${window.location.origin}/?payment_return=1&mid_pay=1&order_id=${encodeURIComponent(cleanId)}&cf_order_id={order_id}`;

      const pgData = await createMidDeliveryCashfreeOrder({
        orderId: ordId,
        trackingToken,
        returnUrl,
        customerPhone: order.customerPhone || userPhone || undefined,
        customerName: order.customerName || userName || undefined,
      }).catch((err) => {
        if (err?.data?.alreadyPaid) {
          return { alreadyPaid: true };
        }
        throw err;
      });

      if (pgData?.alreadyPaid) {
        await refreshTrackedOrders();
        showToast('✅ This order is already paid online!');
        resetLoading();
        return;
      }

      if (!pgData?.success || !pgData?.cfOrderId) {
        showToast(`⚠️ ${pgData?.message || pgData?.error || 'Could not start online payment.'}`);
        resetLoading();
        return;
      }

      const effToken = pgData.trackingToken || trackingToken;
      if (effToken) {
        try {
          window.sessionStorage.setItem(`smm_cf_tok_${pgData.cfOrderId}`, effToken);
        } catch {}
      }
      const pendingMeta = JSON.stringify({
        orderId: pgData.orderId || ordId,
        cfOrderId: pgData.cfOrderId,
        trackingToken: effToken,
        ts: Date.now()
      });
      try {
        window.sessionStorage.setItem('smm_pending_mid_pay', pendingMeta);
        window.localStorage.setItem('smm_pending_mid_pay', pendingMeta);
      } catch {}

      const verifyMidPayNow = () => verifyCashfreePayment({
        cfOrderId: pgData.cfOrderId,
        orderId: pgData.orderId || ordId,
        trackingToken: effToken
      });

      if (pgData.isMock) {
        const amt = pgData.amount || getOrderNumericTotal(order);
        const simulatePaid = typeof window.confirm === 'function'
          ? window.confirm(`[Local Sandbox Mode] Simulate ₹${amt} mid-delivery online payment for Order #${cleanId}?`)
          : true;
        if (!simulatePaid) {
          clearPendingMidPayMeta();
          showToast('Online payment cancelled. Order remains Cash on Delivery.');
          resetLoading();
          return;
        }
      } else {
        const cfResult = await launchCashfreeMidDeliveryCheckout({
          paymentSessionId: pgData.paymentSessionId,
          cashfreeMode: pgData.cashfreeMode,
          env: pgData.environment
        });

        if (cfResult && cfResult.redirect) {
          isMidPayRedirectingRef.current = true;
          return;
        }

        if (cfResult && cfResult.error) {
          let lastData = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const vData = await verifyMidPayNow();
              lastData = vData;
              if (vData?.conflictRefundInitiated) {
                clearPendingMidPayMeta();
                await refreshTrackedOrders();
                showToast(`⚠️ ${vData.message || 'Order was already settled; an automatic refund was initiated.'}`);
                resetLoading();
                return;
              }
              if (vData?.paid) {
                await finalizeMidDeliveryPayment(vData.order, pgData.orderId || ordId);
                return;
              }
              const txStatus = String(vData?.paymentStatus || '').toUpperCase();
              if (['FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(txStatus)) {
                break;
              }
            } catch {}
            if (attempt < 2) await new Promise((r) => setTimeout(r, 2000));
          }
          const finalTx = String(lastData?.paymentStatus || '').toUpperCase();
          if (['FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(finalTx)) {
            clearPendingMidPayMeta();
            showToast(`⚠️ ${cfResult.error.message || 'Online payment cancelled. Order remains unpaid / COD.'}`);
          } else {
            showToast(`⏳ ${cfResult.error.message || 'Payment window closed. If money was debited, your order will update to Paid automatically.'}`);
          }
          resetLoading();
          return;
        }
      }

      const verifyData = await verifyMidPayNow();
      if (verifyData?.conflictRefundInitiated) {
        clearPendingMidPayMeta();
        await refreshTrackedOrders();
        showToast(`⚠️ ${verifyData.message || 'Order was already settled; an automatic refund was initiated.'}`);
        resetLoading();
        return;
      }

      if (verifyData?.success && verifyData?.paid) {
        await finalizeMidDeliveryPayment(verifyData.order, pgData.orderId || ordId);
        return;
      }

      showToast('⏳ Payment not confirmed yet. If debited, your order will automatically update to Paid shortly.');
      resetLoading();

      if (midPayRecoveryTimerRef.current) clearInterval(midPayRecoveryTimerRef.current);
      const pollStart = Date.now();
      midPayRecoveryTimerRef.current = setInterval(async () => {
        if (Date.now() - pollStart > 90000) {
          clearInterval(midPayRecoveryTimerRef.current);
          midPayRecoveryTimerRef.current = null;
          return;
        }
        try {
          const pData = await verifyMidPayNow();
          if (pData?.paid) {
            await finalizeMidDeliveryPayment(pData.order, pgData.orderId || ordId);
          } else if (pData?.conflictRefundInitiated) {
            clearInterval(midPayRecoveryTimerRef.current);
            midPayRecoveryTimerRef.current = null;
            clearPendingMidPayMeta();
            await refreshTrackedOrders();
            showToast(`⚠️ ${pData.message || 'Order already settled; automatic refund initiated.'}`);
          }
        } catch {}
      }, 4000);
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Unable to process online payment right now.'}`);
      resetLoading();
    }
  }, [clearPendingMidPayMeta, finalizeMidDeliveryPayment, midPayLoadingOrderId, refreshTrackedOrders, showToast, userName, userPhone]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const recoverMidPay = async () => {
      if (isMidPayRedirectingRef.current) {
        isMidPayRedirectingRef.current = false;
        setMidPayLoadingOrderId(null);
      }
      let rawMid = null;
      try {
        rawMid = window.sessionStorage.getItem('smm_pending_mid_pay') || window.localStorage.getItem('smm_pending_mid_pay');
      } catch {}
      if (!rawMid) return;
      let parsed = null;
      try { parsed = JSON.parse(rawMid); } catch {
        clearPendingMidPayMeta();
        return;
      }
      const cfOrderId = String(parsed?.cfOrderId || '').trim();
      const orderId = String(parsed?.orderId || '').trim();
      const ts = Number(parsed?.ts || 0);
      if (!cfOrderId || (ts > 0 && Date.now() - ts > 2 * 60 * 60 * 1000)) {
        clearPendingMidPayMeta();
        return;
      }
      try {
        const qp = new URLSearchParams(window.location.search);
        if (qp.get('payment_return') === '1' && qp.get('cf_order_id') === cfOrderId) return;
      } catch {}
      try {
        const res = await verifyCashfreePayment({
          cfOrderId,
          orderId,
          trackingToken: parsed?.trackingToken || ''
        });
        if (res?.conflictRefundInitiated) {
          clearPendingMidPayMeta();
          await refreshTrackedOrders();
          showToast(`⚠️ ${res.message || 'Order was already settled; automatic refund initiated.'}`);
        } else if (res?.paid) {
          await finalizeMidDeliveryPayment(res.order, res.orderId || orderId);
        } else if (['FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(String(res?.paymentStatus || '').toUpperCase())) {
          clearPendingMidPayMeta();
        }
      } catch {}
    };
    const tId = setTimeout(recoverMidPay, 850);
    const onVis = () => { if (!document.hidden) recoverMidPay(); };
    const onPageShow = () => recoverMidPay();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      clearTimeout(tId);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', onPageShow);
      if (midPayRecoveryTimerRef.current) {
        clearInterval(midPayRecoveryTimerRef.current);
        midPayRecoveryTimerRef.current = null;
      }
    };
  }, [clearPendingMidPayMeta, finalizeMidDeliveryPayment, refreshTrackedOrders, showToast]);

  const finalizeVerifiedOnlineOrder = useCallback(async (serverOrder, fallbackDraft = null, fallbackOrderId = null) => {
    if (onlinePayRecoveryTimerRef.current) {
      clearInterval(onlinePayRecoveryTimerRef.current);
      onlinePayRecoveryTimerRef.current = null;
    }
    clearPendingOnlineOrderDraft();
    const rawOrd = serverOrder || {};
    const finalId = rawOrd.id || fallbackDraft?.id || fallbackOrderId || '';
    const cleanId = String(finalId).replace(/^#/, '');
    const tok = rawOrd.tracking_token || rawOrd.trackingToken || fallbackDraft?.trackingToken || '';
    if (finalId && tok) {
      saveTrackedOrderLookup(finalId, tok);
    }
    if (serverOrder && typeof serverOrder === 'object') {
      const normalized = normalizeOrderFromDb({ ...serverOrder, tracking_token: tok });
      setOrders((prev) => [normalized, ...prev.filter((o) => String(o?.id || '').replace(/^#/, '') !== cleanId)]);
    }
    try {
      const phoneCandidate = String(
        rawOrd.customerPhone ||
        rawOrd.customer_phone ||
        rawOrd.addressDetails?.phone ||
        rawOrd.address_details?.phone ||
        fallbackDraft?.customerPhone ||
        userPhone ||
        ''
      ).trim();
      getCustomerSession()
        .then((sess) =>
          syncActivePushSubscriptionForOrder({
            orderId: finalId,
            customerPhone: phoneCandidate,
            trackingToken: tok || '',
            accessToken: sess?.access_token || ''
          })
        )
        .catch(() => {});
    } catch {}
    setCart([]);
    setPreferredTrackOrderId(cleanId || null);
    await refreshTrackedOrders();
    setTrackModalOpen(true);
    showToast(`Payment confirmed! Order #${cleanId} sent to kitchen.`);
  }, [refreshTrackedOrders, showToast, userPhone]);

  const startOnlinePaymentRecoveryPoller = useCallback((pendingDraft, recoveryOrderId, recoveryCfOrderId, recoveryToken = '') => {
    if (!recoveryCfOrderId || !recoveryOrderId) return;
    if (onlinePayRecoveryTimerRef.current) {
      clearInterval(onlinePayRecoveryTimerRef.current);
      onlinePayRecoveryTimerRef.current = null;
    }
    const pollStart = Date.now();
    const timer = setInterval(async () => {
      if (Date.now() - pollStart > 90000) {
        clearInterval(timer);
        if (onlinePayRecoveryTimerRef.current === timer) {
          onlinePayRecoveryTimerRef.current = null;
        }
        return;
      }
      try {
        const pData = await verifyCashfreePayment({
          cfOrderId: recoveryCfOrderId,
          orderId: recoveryOrderId,
          trackingToken: recoveryToken
        });
        if (pData?.success && pData?.paid) {
          clearInterval(timer);
          if (onlinePayRecoveryTimerRef.current === timer) {
            onlinePayRecoveryTimerRef.current = null;
          }
          await finalizeVerifiedOnlineOrder(pData.order, pendingDraft, recoveryOrderId);
          return;
        }
        const txStatus = String(pData?.paymentStatus || '').toUpperCase();
        if (pData && pData.paid === false && ['USER_DROPPED', 'FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(txStatus)) {
          clearInterval(timer);
          if (onlinePayRecoveryTimerRef.current === timer) {
            onlinePayRecoveryTimerRef.current = null;
          }
          clearPendingOnlineOrderDraft();
        }
      } catch {}
    }, 4000);
    onlinePayRecoveryTimerRef.current = timer;
  }, [finalizeVerifiedOnlineOrder]);

  const recoverPendingOnlinePaymentIfAny = useCallback(async ({ force = false, startPollerIfPending = false } = {}) => {
    if (typeof window === 'undefined' || isRecoveringOnlinePayRef.current) return;
    const now = Date.now();
    if (!force && (now - lastOnlineRecoveryCheckAtRef.current < 5000)) return;
    const shouldStartPoller = Boolean(startPollerIfPending || forceOnlineRecoveryPollerRef.current);
    forceOnlineRecoveryPollerRef.current = false;

    const pendingMeta = loadPendingOnlineOrderDraft();
    if (!pendingMeta?.draft) return;
    const pendingDraft = pendingMeta.draft;
    const cfOrderId = String(pendingDraft.cfOrderId || '').trim();
    const orderId = String(pendingDraft.id || '').trim();
    if (!cfOrderId || !orderId) {
      clearPendingOnlineOrderDraft();
      return;
    }
    try {
      const qp = new URLSearchParams(window.location.search);
      const urlCf = qp.get('cf_order_id') || qp.get('order_id');
      if ((qp.get('cf_return') === '1' || qp.get('payment_return') === '1') && urlCf === cfOrderId) {
        return;
      }
    } catch {}

    isRecoveringOnlinePayRef.current = true;
    lastOnlineRecoveryCheckAtRef.current = now;
    try {
      let tok = pendingDraft.trackingToken || '';
      try {
        tok = window.sessionStorage.getItem(`smm_cf_tok_${cfOrderId}`) || tok;
      } catch {}
      const vData = await verifyCashfreePayment({
        cfOrderId,
        orderId,
        trackingToken: tok
      });
      if (vData?.paid) {
        await finalizeVerifiedOnlineOrder(vData.order, pendingDraft, orderId);
      } else {
        const txStatus = String(vData?.paymentStatus || '').toUpperCase();
        const isTerminal = Boolean(
          vData &&
          vData.paid === false &&
          ['USER_DROPPED', 'FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(txStatus)
        );
        if (isTerminal || vData?.conflictRefundInitiated) {
          clearPendingOnlineOrderDraft();
        } else if (shouldStartPoller && !onlinePayRecoveryTimerRef.current) {
          startOnlinePaymentRecoveryPoller(pendingDraft, orderId, cfOrderId, tok);
        }
      }
    } catch {} finally {
      isRecoveringOnlinePayRef.current = false;
    }
  }, [finalizeVerifiedOnlineOrder, startOnlinePaymentRecoveryPoller]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const tId = setTimeout(() => { recoverPendingOnlinePaymentIfAny(); }, 850);
    const onVis = () => {
      if (!document.hidden) recoverPendingOnlinePaymentIfAny();
    };
    const onPageShow = (evt) => {
      const hasDraft = Boolean(loadPendingOnlineOrderDraft()?.draft);
      if (evt?.persisted || hasDraft) {
        forceOnlineRecoveryPollerRef.current = true;
        recoverPendingOnlinePaymentIfAny({ force: true, startPollerIfPending: true });
      }
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      clearTimeout(tId);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', onPageShow);
      if (onlinePayRecoveryTimerRef.current) {
        clearInterval(onlinePayRecoveryTimerRef.current);
        onlinePayRecoveryTimerRef.current = null;
      }
    };
  }, [recoverPendingOnlinePaymentIfAny]);

  // Verify Cashfree redirect return at App root (works regardless of active tab)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const cfOrderId = params.get('cf_order_id') || params.get('order_id');
    const isReturn = params.get('cf_return') === '1' || params.get('payment_return') === '1';
    if (!isReturn || !cfOrderId) return;

    const isMidPayParam = params.get('mid_pay') === '1' || String(cfOrderId || '').startsWith('midpay_');
    const orderIdParam = params.get('order_id') || '';
    const cleanOrderParam = orderIdParam.replace(/^#+/, '');

    let cancelled = false;
    (async () => {
      showToast('Verifying online payment with Cashfree...');
      let pendingMidMeta = null;
      try {
        const rawMid = window.sessionStorage.getItem('smm_pending_mid_pay') || window.localStorage.getItem('smm_pending_mid_pay');
        if (rawMid) pendingMidMeta = JSON.parse(rawMid);
      } catch {}
      const isMidRedirectMatch = Boolean(
        isMidPayParam || (pendingMidMeta && String(pendingMidMeta.cfOrderId || '') === String(cfOrderId))
      );

      try {
        let storedTok = window.sessionStorage.getItem(`smm_cf_tok_${cfOrderId}`) || pendingMidMeta?.trackingToken || '';
        if (!storedTok && cleanOrderParam) {
          const hit = loadTrackedOrderLookups().find((x) => String(x.orderId || '').replace(/^#/, '') === cleanOrderParam);
          if (hit?.trackingToken) storedTok = hit.trackingToken;
        }
        const res = await verifyCashfreePayment({
          cfOrderId,
          orderId: orderIdParam || pendingMidMeta?.orderId || undefined,
          trackingToken: storedTok
        });
        if (cancelled) return;
        if (res?.conflictRefundInitiated) {
          clearPendingMidPayMeta();
          clearPendingOnlineOrderDraft();
          await refreshTrackedOrders();
          showToast(`⚠️ ${res.message || 'Order was already completed; an automatic refund has been initiated.'}`);
        } else if (res?.paid) {
          const cleanId = String(res.order?.id || res.orderId || cleanOrderParam || '').replace(/^#/, '');
          const tok = res.trackingToken || res.order?.tracking_token || storedTok;
          if (cleanId && tok) {
            saveTrackedOrderLookup(`#${cleanId}`, tok);
          }
          try {
            const ordObj = res.order || {};
            const phoneCandidate = String(
              ordObj.customerPhone ||
              ordObj.customer_phone ||
              ordObj.addressDetails?.phone ||
              ordObj.address_details?.phone ||
              userPhone ||
              ''
            ).trim();
            getCustomerSession()
              .then((sess) =>
                syncActivePushSubscriptionForOrder({
                  orderId: cleanId,
                  customerPhone: phoneCandidate,
                  trackingToken: tok || '',
                  accessToken: sess?.access_token || ''
                })
              )
              .catch(() => {});
          } catch {}
          const resolvedMidPay = Boolean(
            isMidRedirectMatch || res?.isMidDelivery || res?.order?.address_details?.paidMidDelivery
          );
          if (resolvedMidPay) {
            await finalizeMidDeliveryPayment(res.order, res.orderId || orderIdParam);
          } else {
            clearPendingOnlineOrderDraft();
            if (onlinePayRecoveryTimerRef.current) {
              clearInterval(onlinePayRecoveryTimerRef.current);
              onlinePayRecoveryTimerRef.current = null;
            }
            setCart([]);
            setPreferredTrackOrderId(cleanId || null);
            await refreshTrackedOrders();
            setTrackModalOpen(true);
            showToast(`Payment confirmed! Order #${cleanId} sent to kitchen.`);
          }
        } else {
          const txStatus = String(res?.paymentStatus || '').toUpperCase();
          if (isMidRedirectMatch) {
            if (res && res.paid === false && ['FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(txStatus)) {
              clearPendingMidPayMeta();
            }
          } else {
            if (res && res.paid === false && ['USER_DROPPED', 'FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(txStatus)) {
              clearPendingOnlineOrderDraft();
            } else {
              const pendingMeta = loadPendingOnlineOrderDraft();
              if (pendingMeta?.draft && !onlinePayRecoveryTimerRef.current) {
                startOnlinePaymentRecoveryPoller(pendingMeta.draft, pendingMeta.draft.id, pendingMeta.draft.cfOrderId, storedTok || pendingMeta.draft.trackingToken || '');
              }
            }
          }
          showToast(isMidRedirectMatch ? 'Payment is not confirmed yet. We will keep checking automatically.' : 'Payment was not completed. Your tray is still saved.');
        }
      } catch (err) {
        if (!cancelled) {
          showToast(err?.message || 'Could not confirm Cashfree payment yet. Check Track Order.');
        }
      } finally {
        setMidPayLoadingOrderId(null);
        isMidPayRedirectingRef.current = false;
        if (!cancelled) {
          window.history.replaceState({}, '', window.location.pathname);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [clearPendingMidPayMeta, finalizeMidDeliveryPayment, refreshTrackedOrders, showToast, startOnlinePaymentRecoveryPoller, userPhone]);

  // Handle lock-screen push deep-links (?trackOrder=<id>) & warm SW click messages
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const triggerDeepLinkTrackerSync = () => {
      trackingDeepLinkReqRef.current += 1;
      const reqId = trackingDeepLinkReqRef.current;
      setTrackingDeepLinkLoading(true);
      refreshTrackedOrders()
        .catch(() => {})
        .finally(() => {
          if (trackingDeepLinkReqRef.current === reqId) {
            setTrackingDeepLinkLoading(false);
          }
        });
    };

    try {
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.has('trackOrder') && !urlParams.has('payment_return') && !urlParams.has('cf_return')) {
        const requestedTrackOrderId = String(urlParams.get('trackOrder') || '').trim().replace(/^#+/, '');
        try {
          urlParams.delete('trackOrder');
          const nextQs = urlParams.toString();
          const cleanUrl = `${window.location.pathname}${nextQs ? '?' + nextQs : ''}${window.location.hash || ''}`;
          window.history.replaceState({}, '', cleanUrl);
        } catch {}
        if (requestedTrackOrderId) {
          setTimeout(() => {
            setPreferredTrackOrderId(requestedTrackOrderId);
            setTrackModalOpen(true);
            triggerDeepLinkTrackerSync();
          }, 200);
        }
      }
    } catch {}

    let handleSwMessage = null;
    try {
      if ('serviceWorker' in navigator) {
        handleSwMessage = (event) => {
          if (event.data?.type === 'OPEN_ORDER_TRACKER') {
            const clickedOrderId = String(event.data.orderId || '').trim().replace(/^#+/, '');
            setPreferredTrackOrderId(clickedOrderId || null);
            setTrackModalOpen(true);
            triggerDeepLinkTrackerSync();
          }
        };
        navigator.serviceWorker.addEventListener('message', handleSwMessage);
      }
    } catch {}

    return () => {
      if (handleSwMessage && 'serviceWorker' in navigator) {
        try {
          navigator.serviceWorker.removeEventListener('message', handleSwMessage);
        } catch {}
      }
    };
  }, [refreshTrackedOrders]);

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
        triggerWeeklyWelcomeEmail(session);
      } else {
        setIsLoggedIn(false);
        refreshTrackedOrders(null);
        refreshAddresses(null, userPhone);
      }
    };

    getCustomerSession().then(applyAuthSession).catch(() => {});
    const stopAuth = subscribeCustomerAuth(applyAuthSession);

    refreshLiveMenu(false);
    const stopDishes = subscribeTableRealtime('store-dishes', 'dishes', () => {
      if (Date.now() < muteDishesSyncUntilRef.current) return;
      refreshLiveMenu(true);
    });
    const stopKitchenStock = subscribeKitchenStockSync((payload) => {
      const delIds = Array.isArray(payload?.updated_delivery_ids) ? payload.updated_delivery_ids : [];
      if (delIds.length === 0) return;
      muteDishesSyncUntilRef.current = Date.now() + 2500;
      setRawDishes((prev) => applyKitchenStockPatchToList(prev, {
        ids: delIds,
        isAvailable: payload.is_available !== false,
        availField: 'in_stock'
      }));
    });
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
      stopKitchenStock();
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

  // Defensive scroll-lock recovery on back/forward navigation, bfcache restore, or tab return
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const onPopStateLockSync = () => {
      syncPageScrollLock();
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => syncPageScrollLock());
      }
    };
    const onPageShowLockSync = () => {
      syncPageScrollLock();
    };
    const onVisibilityLockSync = () => {
      if (!document.hidden) {
        syncPageScrollLock();
      }
    };
    window.addEventListener('popstate', onPopStateLockSync);
    window.addEventListener('pageshow', onPageShowLockSync);
    document.addEventListener('visibilitychange', onVisibilityLockSync);
    return () => {
      window.removeEventListener('popstate', onPopStateLockSync);
      window.removeEventListener('pageshow', onPageShowLockSync);
      document.removeEventListener('visibilitychange', onVisibilityLockSync);
    };
  }, []);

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
    if ((trackModalOpen || myOrdersModalOpen) && !trackingDeepLinkLoading) {
      refreshTrackedOrders();
    }
  }, [trackModalOpen, myOrdersModalOpen, trackingDeepLinkLoading, refreshTrackedOrders]);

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
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.classList.toggle('smm-maintenance-active', getMaintenanceState().active);
      }
      if (getMaintenanceState().active) {
        setStatusMode('closed');
        return;
      }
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

  const closedDisplayInfo = useMemo(
    () => (statusMode === 'closed' ? getStoreClosedDisplayInfo(storeSettings, new Date(closedTickMs)) : null),
    [statusMode, storeSettings, closedTickMs]
  );

  // Refresh closed-kitchen countdown while closed (1s under 1h for smooth seconds, 15s otherwise)
  useEffect(() => {
    if (statusMode !== 'closed') return undefined;
    const stepMs = (closedDisplayInfo?.hasTimer && (closedDisplayInfo?.remainingSeconds || 0) < 3600) ? 1000 : 15000;
    const timer = setInterval(() => {
      setClosedTickMs(Date.now());
    }, stepMs);
    return () => clearInterval(timer);
  }, [statusMode, closedDisplayInfo?.hasTimer, closedDisplayInfo?.remainingSeconds]);

  const effectiveOpenTime = selectedBranch.openTime;
  const effectiveCloseTime = selectedBranch.closeTime;

  const handleRefreshKitchenStatus = async () => {
    const cfg = (await refreshLiveSettings()) || storeSettings;
    const liveMode = getMaintenanceState().active
      ? 'closed'
      : (cfg && Object.keys(cfg).length > 0 ? resolveStoreStatusMode(cfg) : statusMode);
    const openStr = cfg?.openTime || cfg?.storeOpenTime || effectiveOpenTime;
    const closeStr = cfg?.closeTime || cfg?.storeCloseTime || effectiveCloseTime;
    if (liveMode === 'rush' || liveMode === 'busy') {
      showToast(`⚡ High Kitchen Rush • Hours: ${openStr} – ${closeStr}`);
    } else if (liveMode === 'closed') {
      if (getMaintenanceState().active) {
        const maintInfo = getStoreClosedDisplayInfo(cfg);
        showToast(maintInfo.toastText || '🛠️ We are under maintenance. Please do not order till 12:30 PM.');
      } else {
        showToast(
          cfg?.storeOpen === false
            ? `🌙 Store Closed by Kitchen • Reopens ${openStr}`
            : `🕒 Kitchen Closed • Hours: ${openStr} – ${closeStr}`
        );
      }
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

  const addToCart = ({ dish, portion, spiceLevel = '', sauce = '', addOns = [], ingredientQuantities = undefined, quantity = 1, unitPrice }) => {
    if (dish.inStockNow === false) {
      showToast(`${dish.name} is currently unavailable (${dish.stockReason || 'Sold Out'})`);
      return;
    }
    if (portion?.isUnifiedPortion && portion?.inStock === false) {
      showToast(`${dish.name} (${portion.label || 'Portion'}) is currently Sold Out`);
      return;
    }
    const portionId = portion?.key || portion?.id || 'default';
    const spicePart = typeof spiceLevel === 'string' ? spiceLevel.trim() : '';
    const saucePart = typeof sauce === 'string' ? sauce.trim() : '';
    const addOnIds = addOns.map((a) => a.id).toSorted().join(',');
    const ingPart = ingredientQuantities && typeof ingredientQuantities === 'object' && !Array.isArray(ingredientQuantities)
      ? Object.keys(ingredientQuantities)
          .toSorted()
          .filter((k) => ingredientQuantities[k] !== undefined && ingredientQuantities[k] !== null && ingredientQuantities[k] !== '')
          .map((k) => `${k}:${String(ingredientQuantities[k])}`)
          .join(',')
      : '';
    const cartKey = `${dish.id}::${portionId}::${spicePart}::${saucePart}::${addOnIds}::${ingPart}`;

    setCart((prev) => {
      const existing = prev.find((e) => e.cartKey === cartKey);
      if (existing) {
        return prev.map((e) =>
          e.cartKey === cartKey ? { ...e, quantity: e.quantity + quantity } : e
        );
      }
      return [...prev, { cartKey, dish, portion, spiceLevel: spicePart, sauce: saucePart, addOns, ingredientQuantities, quantity, unitPrice }];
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
    const detailPres = resolveDishDetailPresentation(dish);
    const customSpiceOpts = dish.detailOptions?.spiceOptions || dish.detail_options?.spiceOptions;
    const effectiveSpiceList = (!customSpiceOpts?.length && Array.isArray(dish.spiceLevels) && dish.spiceLevels.length > 0)
      ? dish.spiceLevels
      : detailPres.spices;
    const spiceMatch = effectiveSpiceList.find((s) => s === settings.defaultSpice);
    const quickSpice = detailPres.showSpice
      ? (spiceMatch || effectiveSpiceList[0] || settings.defaultSpice || 'Medium Classic')
      : '';
    const quickSauce = detailPres.showSauce ? (detailPres.sauces[0] || '') : '';

    const pv = normalizePortionVariants(dish.portionVariants ?? dish.portion_variants);
    if (pv && pv.enabled) {
      const preferred = resolveDishPortion(dish, dish.lastOrderedPortion || '', '', { preferInStock: true })?.portion || pv.portions[1];
      const unifiedPortion = preferred ? { ...preferred, id: preferred.key, isUnifiedPortion: true } : null;
      addToCart({
        dish,
        portion: unifiedPortion,
        spiceLevel: quickSpice,
        sauce: quickSauce,
        addOns: [],
        quantity: 1,
        unitPrice: Number(preferred?.price || dish.price || 0),
      });
      return;
    }
    const defaultPortion = dish.portions?.[0] || null;
    addToCart({
      dish,
      portion: defaultPortion,
      spiceLevel: quickSpice,
      sauce: quickSauce,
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
        const strippedKey = item?.name ? stripHalfFullFromDishName(item.name).normalizedKey : '';
        let aliasPortion = '';
        let dish = menuItems.find((m) => m.id === item?.id || m.name === item?.name) || null;
        if (!dish) {
          for (const m of menuItems) {
            const halfSnap = m.portionVariants?.legacyPairBackup?.halfDish;
            if (halfSnap && ((item?.id && halfSnap.id === item.id) || (item?.name && String(halfSnap.name || '').toLowerCase() === String(item.name).toLowerCase()))) {
              dish = m;
              aliasPortion = 'half';
              break;
            }
          }
        }
        if (!dish && strippedKey) {
          dish = menuItems.find((m) => stripHalfFullFromDishName(m.name).normalizedKey === strippedKey) || null;
        }
        if (!dish || dish.inStockNow === false) {
          skippedCount += 1;
          continue;
        }
        const pv = normalizePortionVariants(dish.portionVariants ?? dish.portion_variants);
        let portion = null;
        let unitPrice = dish.price;
        if (pv && pv.enabled) {
          const reqKey = item.portion || item.portionId || aliasPortion || stripHalfFullFromDishName(item.name || '').role || '';
          const pMatch = resolveDishPortion(dish, reqKey, item.name || '', { preferInStock: true })?.portion || pv.portions[1];
          if (pMatch && pMatch.inStock === false) {
            skippedCount += 1;
            continue;
          }
          portion = pMatch ? { ...pMatch, id: pMatch.key, isUnifiedPortion: true } : null;
          unitPrice = pMatch ? Number(pMatch.price || dish.price) : dish.price;
        } else {
          portion = item.portionId
            ? (dish.portions || []).find((p) => p.id === item.portionId) || dish.portions?.[0] || null
            : dish.portions?.[0] || null;
          unitPrice = dish.price + (portion ? Number(portion.delta || 0) : 0);
        }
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
        closedInfo={closedDisplayInfo}
      />

      {/* Top Navigation Bar */}
      <TopBar
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        onOpenCategories={() => setCategoryExplorerOpen(true)}
        onOpenCorners={() => setCornersExplorerOpen(true)}
        hasCorners={outletCorners.length > 0}
        cornersOpen={cornersExplorerOpen}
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
        closedInfo={closedDisplayInfo}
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
              closedInfo={closedDisplayInfo}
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
                if (statusMode === 'closed' && closedDisplayInfo) {
                  if (closedDisplayInfo.closedMode === 'maintenance') {
                    showToast(
                      closedDisplayInfo.toastText ||
                        `🛠️ We are under maintenance — please do not order till ${closedDisplayInfo.openTimeStr}.`
                    );
                  } else {
                    const reopenHint = closedDisplayInfo.closedMode === 'opening_soon'
                      ? `when we open at ${closedDisplayInfo.openTimeStr}`
                      : (closedDisplayInfo.closedMode === 'closed_night'
                        ? `when we reopen tomorrow at ${closedDisplayInfo.openTimeStr}`
                        : 'for when orders resume');
                    showToast(`🍽️ Browsing Menu — save your favorites to basket ${reopenHint}!`);
                  }
                } else if (statusMode === 'rush') {
                  showToast('⚡ High kitchen rush — browse the menu and save your basket while we catch up!');
                }
              }}
            />

            <div id="home-menu-section" className="scroll-mt-20">
              <MenuPage
                items={outletMenuItems}
                categories={outletCategories}
                outletCorners={outletCorners}
                activeOutlet={resolvedOutlet}
                onSelectOutlet={handleSelectOutlet}
                onOpenCornersExplorer={() => setCornersExplorerOpen(true)}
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
                statusMode={statusMode}
                rushRemainingSeconds={rushRemainingSeconds}
                storeSettings={storeSettings}
                closedInfo={closedDisplayInfo}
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
            onOpenCornersExplorer={() => setCornersExplorerOpen(true)}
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
            statusMode={statusMode}
            rushRemainingSeconds={rushRemainingSeconds}
            storeSettings={storeSettings}
            closedInfo={closedDisplayInfo}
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
            closedInfo={closedDisplayInfo}
            onUpdateQty={handleUpdateQty}
            onRemoveItem={handleRemoveItem}
            onQuickAdd={handleQuickAdd}
            onClearCart={() => setCart([])}
            onBrowseMenu={() => setActiveTab('menu')}
            onOrderCreated={(newOrd) => {
              setOrders((prev) => [newOrd, ...prev.filter((p) => p.id !== newOrd.id)]);
              refreshTrackedOrders();
              try {
                const rawOrderId = newOrd?.rawId || newOrd?.id || '';
                const phoneCandidate = String(
                  newOrd?.customerPhone ||
                  newOrd?.customer_phone ||
                  newOrd?.addressDetails?.phone ||
                  userPhone ||
                  ''
                ).trim();
                getCustomerSession()
                  .then((sess) =>
                    syncActivePushSubscriptionForOrder({
                      orderId: rawOrderId,
                      customerPhone: phoneCandidate,
                      trackingToken: newOrd?.trackingToken || '',
                      accessToken: sess?.access_token || ''
                    })
                  )
                  .catch(() => {});
              } catch {}
            }}
            onOpenTrack={() => setTrackModalOpen(true)}
            onFinalizeVerifiedOnlineOrder={finalizeVerifiedOnlineOrder}
            onStartOnlinePaymentPoller={startOnlinePaymentRecoveryPoller}
            isOnlinePaymentRecoveringRef={onlinePayRecoveryTimerRef}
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
        onOpenCorners={() => setCornersExplorerOpen(true)}
        hasCorners={outletCorners.length > 0}
        cornersOpen={cornersExplorerOpen}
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
          key={selectedDish.id}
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

      <CornersExplorerModal
        open={cornersExplorerOpen}
        corners={outletCorners}
        items={menuItems}
        categories={categories}
        storeSettings={storeSettings}
        mainCornerImage={selectedBranch.mainCornerImage}
        cart={cart}
        cartCount={cartCount}
        cartTotal={cartTotal}
        onClose={() => setCornersExplorerOpen(false)}
        onSelectDish={(dish, portion = null) => {
          setSelectedDish(dish);
          setSelectedDishPortion(portion);
        }}
        onQuickAdd={handleQuickAdd}
        onDecrementDish={handleDecrementDish}
        onGoToCart={() => {
          setCornersExplorerOpen(false);
          setActiveTab('cart');
        }}
        onSelectOutletAndClose={(outletId) => {
          handleSelectOutlet(outletId);
          setActiveTab('menu');
        }}
      />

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
        loading={trackingDeepLinkLoading || ordersLoading}
        storeSettings={storeSettings}
        preferredOrderId={preferredTrackOrderId}
        userPhone={userPhone}
        onNotify={showToast}
        onRefresh={() => refreshTrackedOrders()}
        onClose={() => {
          setTrackModalOpen(false);
          setPreferredTrackOrderId(null);
          setTrackingDeepLinkLoading(false);
        }}
        onViewMyOrders={() => setMyOrdersModalOpen(true)}
        onBrowseMenu={() => setActiveTab('menu')}
        onLookupOrder={async (orderIdInput, tokenInput) => {
          saveTrackedOrderLookup(orderIdInput, tokenInput);
          await refreshTrackedOrders();
        }}
        onPayMidDelivery={handlePayMidDelivery}
        midPayLoadingOrderId={midPayLoadingOrderId}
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
        onPayMidDelivery={handlePayMidDelivery}
        midPayLoadingOrderId={midPayLoadingOrderId}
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
