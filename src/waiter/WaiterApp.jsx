import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Bell, Lock, Volume2, RefreshCw, Utensils, CheckCircle2, ClipboardList,
  UserCheck, AlertTriangle, Search, Plus, Minus, XCircle, Shield, Moon, Sun, LayoutGrid, Layers,
  ChevronDown, ChevronUp, ShoppingBag, X
} from 'lucide-react';
import { supabase } from '../../supabaseClient.js';
import { requestWakeLock, releaseWakeLock } from '../../wakeLockService.js';
import { unlockPortalAudio, playWaiterReadyDoubleChime } from '../utils/kitchenAudio.js';
import { useModalScrollLock } from '../utils/scrollLock.js';
import {
  triggerNativeAlarm,
  acknowledgeNativeAlert,
  stopNativeAlarm,
  updateNativeOngoingStatus,
  setNativeShiftState,
  subscribeNativeAlarmStopped
} from '../lib/nativeBridge.ts';
import {
  resolveDineInDishPrice,
  normalizeKotStation,
  applyRealtimeRowDelta,
  applyKitchenStockPatchToList,
  detectColdFoodAlerts,
  sortKdsSessionRounds,
  canWaiterCancelKotItem
} from '../../api/_dineIn.js';
import './waiter.css';

const SESSION_KEY = 'smm_waiter_session';
const MENU_CACHE_KEY = 'smm_waiter_menu_cache';
const THEME_STORAGE_KEY = 'smm_waiter_theme';

function readStoredTheme() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'olive-dark' ? 'olive-dark' : 'light';
  } catch {
    return 'light';
  }
}

function formatRs(val) {
  return `₹${Math.round(Number(val) || 0).toLocaleString('en-IN')}`;
}

function formatAgoLabel(ts, nowMs) {
  if (!ts) return 'just now';
  const ms = new Date(ts).getTime();
  if (!Number.isFinite(ms)) return '';
  const mins = Math.max(0, Math.floor((nowMs - ms) / 60000));
  if (mins === 0) return 'just now';
  return `${mins}m ago`;
}

function readStoredWaiterSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.token && parsed?.waiter?.id) return parsed;
  } catch {}
  return null;
}

function readMenuCache() {
  try {
    const raw = localStorage.getItem(MENU_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.version && Array.isArray(parsed.items)) return parsed;
  } catch {}
  return null;
}

function CategoryThumb({ image, emoji, tint, alt, isAll = false }) {
  const [failed, setFailed] = useState(false);
  if (isAll) {
    return (
      <span className="wt-cat-rail-icon is-all" aria-hidden="true">
        <LayoutGrid size={16} />
      </span>
    );
  }
  const src = String(image || '').trim();
  const hasImage = Boolean(src) && !failed;
  return (
    <span
      className="wt-cat-rail-icon"
      style={!hasImage && tint ? { backgroundColor: tint } : undefined}
      aria-hidden="true"
    >
      {hasImage ? (
        <img src={src} alt={alt || ''} loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <span>{emoji || '🍽️'}</span>
      )}
    </span>
  );
}

export default function WaiterApp() {
  const [authSession, setAuthSession] = useState(() => readStoredWaiterSession());
  const [wtTheme, setWtTheme] = useState(() => readStoredTheme());
  const [pinDigits, setPinDigits] = useState('');
  const [pinError, setPinError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [activeTab, setActiveTab] = useState('tables'); // 'tables' | 'ready' | 'my-tables'
  const [sections, setSections] = useState([]);
  const [tables, setTables] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [kotBatches, setKotBatches] = useState([]);
  const [kotItems, setKotItems] = useState([]);
  const [categories, setCategories] = useState(() => readMenuCache()?.categories || []);
  const [menuItems, setMenuItems] = useState(() => readMenuCache()?.items || []);

  const [sectionFilter, setSectionFilter] = useState('all');
  const [alertsLive, setAlertsLive] = useState(false);
  const [wakeLocked, setWakeLocked] = useState(false);
  const [readyBanner, setReadyBanner] = useState(null);
  const [toastMsg, setToastMsg] = useState('');
  const [cancelModalItem, setCancelModalItem] = useState(null);
  const [cancelQty, setCancelQty] = useState(1);
  const [cancelReasonChip, setCancelReasonChip] = useState('Customer Changed Mind');
  const [cancelCustomNote, setCancelCustomNote] = useState('');
  const [isCancellingItem, setIsCancellingItem] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Order Sheet state
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [menuSearch, setMenuSearch] = useState('');
  const [menuCatFilter, setMenuCatFilter] = useState('all');
  const [menuDietFilter, setMenuDietFilter] = useState('all'); // 'all' | 'veg' | 'nonveg'
  const [showCategoryGrid, setShowCategoryGrid] = useState(false);
  const [isCartExpanded, setIsCartExpanded] = useState(false);
  const [showFiredRounds, setShowFiredRounds] = useState(false);
  const [cart, setCart] = useState([]);
  const [isFiring, setIsFiring] = useState(false);

  const prevItemsStatusRef = useRef(new Map());
  const sessionsRef = useRef([]);
  const toastTimerRef = useRef(null);
  const menuPaneRef = useRef(null);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    try { localStorage.setItem(THEME_STORAGE_KEY, wtTheme); } catch {}
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-wt-theme', wtTheme);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', wtTheme === 'olive-dark' ? '#131110' : '#F5F0E7');
    }
  }, [wtTheme]);

  const showNotice = useCallback((msg) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), 3200);
  }, []);

  const clearWaiterSession = useCallback(() => {
    try { localStorage.removeItem(SESSION_KEY); } catch {}
    setAuthSession(null);
    setPinDigits('');
    setSelectedTableId(null);
    setCart([]);
    setAlertsLive(false);
    stopNativeAlarm();
    setNativeShiftState({ active: false, role: 'waiter' });
    releaseWakeLock().catch(() => {});
  }, []);

  const callWaiterApi = useCallback(async (action, payload = {}, overrideToken = null) => {
    const token = overrideToken || authSession?.token;
    const res = await fetch('/api/dine-in', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}`, 'x-admin-token': token } : {})
      },
      body: JSON.stringify({ action, ...payload })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        if (action !== 'waiter_login' && res.status === 401) clearWaiterSession();
      }
      throw new Error(data?.error || `Request failed (${res.status})`);
    }
    return data;
  }, [authSession?.token, clearWaiterSession]);

  const loadBootstrap = useCallback(async (sessionObj) => {
    const target = sessionObj || authSession;
    if (!target?.token) return;
    try {
      const cached = readMenuCache();
      const data = await callWaiterApi('waiter_bootstrap', {
        knownMenuVersion: cached?.version || ''
      }, target.token);

      setSections(Array.isArray(data.sections) ? data.sections : []);
      setTables(Array.isArray(data.tables) ? data.tables : []);
      setSessions(Array.isArray(data.sessions) ? data.sessions : []);
      setKotBatches(Array.isArray(data.kotBatches) ? data.kotBatches : []);
      const itemsList = Array.isArray(data.kotItems) ? data.kotItems : [];
      setKotItems(itemsList);

      const statusMap = new Map();
      for (const it of itemsList) statusMap.set(String(it.id), it.item_status);
      prevItemsStatusRef.current = statusMap;

      if (data.menuChanged && Array.isArray(data.dineInMenuItems)) {
        const nextCats = Array.isArray(data.dineInCategories) ? data.dineInCategories : [];
        const nextItems = data.dineInMenuItems;
        setCategories(nextCats);
        setMenuItems(nextItems);
        try {
          localStorage.setItem(MENU_CACHE_KEY, JSON.stringify({
            version: data.menuVersion,
            categories: nextCats,
            items: nextItems
          }));
        } catch {}
      }

      if (target.waiter?.assigned_section_id) {
        setSectionFilter(target.waiter.assigned_section_id);
      }
    } catch (err) {
      showNotice(err.message);
    }
  }, [authSession, callWaiterApi, showNotice]);

  // Lightweight 60s client clock tick (ZERO database queries) for 3m+ cold-food labels
  useEffect(() => {
    let active = true;
    let timerId = null;
    const scheduleTick = () => {
      timerId = setTimeout(() => {
        if (!active) return;
        setNowMs(Date.now());
        scheduleTick();
      }, 60000);
    };
    scheduleTick();
    return () => {
      active = false;
      if (timerId) clearTimeout(timerId);
    };
  }, []);

  useEffect(() => {
    return subscribeNativeAlarmStopped((alertId) => {
      const clean = String(alertId || '').trim();
      setReadyBanner(cur => {
        if (!cur) return null;
        if (!clean || `ready-${cur.itemId}` === clean) return null;
        return cur;
      });
    });
  }, []);

  // Bootstrap & Subscribe to Supabase Realtime cleanly (Server-Side Waiter Filter!)
  useEffect(() => {
    if (!authSession?.waiter?.id) return undefined;
    const waiterId = String(authSession.waiter.id);
    loadBootstrap(authSession);

    if (!supabase) return undefined;

    const itemsChannel = supabase
      .channel(`smm-waiter-items-${waiterId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'dine_in_kot_items',
          filter: `waiter_id=eq.${waiterId}`
        },
        (payload) => {
          const next = payload?.new;
          if (next && next.id) {
            const prevStatus = prevItemsStatusRef.current.get(String(next.id));
            prevItemsStatusRef.current.set(String(next.id), next.item_status);
            const sesMatch = sessionsRef.current.find(s => String(s.id) === String(next.session_id));
            const tableLabel = sesMatch?.table_label || 'Table';
            if (next.item_status === 'ready' && prevStatus !== 'ready' && !next.is_voided) {
              playWaiterReadyDoubleChime();
              triggerNativeAlarm({
                alertId: `ready-${next.id}`,
                title: `Food Ready • Table ${tableLabel}`,
                body: `${next.qty || 1}x ${next.item_name} ready to serve at pass`,
                type: 'food_ready',
                loopSound: true
              });
              setReadyBanner({
                itemId: next.id,
                tableLabel,
                itemName: next.item_name,
                qty: next.qty || 1
              });
            } else if (next.item_status === 'cancelled' && prevStatus !== 'cancelled' && next.cancelled_by_role !== 'waiter') {
              triggerNativeAlarm({
                alertId: `cancel-${next.id}`,
                title: `Item Cancelled • Table ${tableLabel}`,
                body: `${next.qty || 1}x ${next.item_name} was cancelled`,
                type: 'cancel',
                loopSound: true
              });
            } else if (next.item_status === 'served' || next.is_voided) {
              acknowledgeNativeAlert(`ready-${next.id}`);
            }
          }
          setKotItems(prev => applyRealtimeRowDelta(prev, payload, 'id'));
          setNowMs(Date.now());
        }
      )
      .subscribe((status) => {
        setAlertsLive(status === 'SUBSCRIBED');
      });

    const floorChannel = supabase
      .channel(`smm-waiter-floor-${waiterId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dine_in_tables' }, (payload) => {
        setTables(prev => applyRealtimeRowDelta(prev, payload, 'id'));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dine_in_sessions' }, (payload) => {
        const next = payload?.new;
        if (next && !['open', 'billed'].includes(next.status)) {
          setSessions(prev => prev.filter(s => String(s.id) !== String(next.id)));
          setKotItems(prev => prev.filter(i => String(i.session_id) !== String(next.id)));
          setKotBatches(prev => prev.filter(b => String(b.session_id) !== String(next.id)));
          return;
        }
        setSessions(prev => applyRealtimeRowDelta(prev, payload, 'id'));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dine_in_kot_batches' }, (payload) => {
        setKotBatches(prev => applyRealtimeRowDelta(prev, payload, 'id'));
      })
      .subscribe();

    const stockChannel = supabase
      .channel('kitchen_stock_sync')
      .on('broadcast', { event: 'stock_toggled' }, (evt) => {
        const p = evt?.payload || {};
        const diIds = Array.isArray(p.updated_dine_in_ids) ? p.updated_dine_in_ids : [];
        if (diIds.length === 0) return;
        const nextAvail = p.is_available !== false;
        if (!nextAvail) {
          triggerNativeAlarm({
            alertId: `stock-${p.item_name || diIds[0] || Date.now()}`,
            title: 'Item Out of Stock',
            body: `${p.item_name || 'Dine-In dish'} marked Out of Stock by Kitchen`,
            type: 'inventory_alert',
            loopSound: false
          });
        }
        setMenuItems(prev => {
          const next = applyKitchenStockPatchToList(prev, {
            ids: diIds,
            isAvailable: nextAvail,
            availField: 'is_available',
            stockOutMode: p.stock_out_mode || null,
            stockOutDate: p.stock_out_date || null
          });
          try {
            const cached = readMenuCache();
            if (cached) {
              localStorage.setItem(MENU_CACHE_KEY, JSON.stringify({ ...cached, items: next }));
            }
          } catch {}
          return next;
        });
      })
      .subscribe();

    return () => {
      try { supabase.removeChannel(itemsChannel); } catch {}
      try { supabase.removeChannel(floorChannel); } catch {}
      try { supabase.removeChannel(stockChannel); } catch {}
    };
  }, [authSession, loadBootstrap]);

  const submitPin = useCallback(async (pinValue) => {
    if (!/^\d{4}$/.test(pinValue) || isLoggingIn) return;
    setIsLoggingIn(true);
    setPinError('');
    await unlockPortalAudio();
    const wlOk = await requestWakeLock();
    setWakeLocked(wlOk);

    try {
      const res = await callWaiterApi('waiter_login', { pin: pinValue });
      const nextSession = { token: res.token, waiter: res.waiter };
      try { localStorage.setItem(SESSION_KEY, JSON.stringify(nextSession)); } catch {}
      setAuthSession(nextSession);
      setPinDigits('');
    } catch (err) {
      setPinError(err.message || 'Invalid 4-digit PIN');
      setPinDigits('');
    } finally {
      setIsLoggingIn(false);
    }
  }, [callWaiterApi, isLoggingIn]);

  const handleDigitTap = useCallback((digit) => {
    if (isLoggingIn) return;
    setPinError('');
    setPinDigits(prev => {
      if (prev.length >= 4) return prev;
      const next = prev + digit;
      if (next.length === 4) {
        setTimeout(() => submitPin(next), 60);
      }
      return next;
    });
  }, [isLoggingIn, submitPin]);

  useEffect(() => {
    if (authSession || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        handleDigitTap(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        if (!isLoggingIn) {
          setPinError('');
          setPinDigits(p => p.slice(0, -1));
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (!isLoggingIn) {
          setPinError('');
          setPinDigits('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authSession, handleDigitTap, isLoggingIn]);

  const handleMarkItemServed = useCallback(async (itemId) => {
    prevItemsStatusRef.current.set(String(itemId), 'served');
    acknowledgeNativeAlert(`ready-${itemId}`);
    setKotItems(prev => prev.map(it => (String(it.id) === String(itemId) ? { ...it, item_status: 'served', served_at: new Date().toISOString() } : it)));
    setReadyBanner(cur => (cur && String(cur.itemId) === String(itemId) ? null : cur));
    try {
      await callWaiterApi('update_kot_item_status', { itemId, newStatus: 'served' });
      showNotice('✓ Marked Served');
    } catch (err) {
      showNotice(err.message);
      loadBootstrap();
    }
  }, [callWaiterApi, loadBootstrap, showNotice]);

  const openCancelModal = (item) => {
    if (!item || !canWaiterCancelKotItem(item)) return;
    const maxQty = Math.max(1, Math.round(Number(item.qty) || 1));
    setCancelModalItem(item);
    setCancelQty(maxQty);
    setCancelReasonChip('Customer Changed Mind');
    setCancelCustomNote('');
  };

  const handleConfirmWaiterCancel = async () => {
    if (!cancelModalItem || isCancellingItem) return;
    setIsCancellingItem(true);
    const reason = cancelCustomNote.trim()
      ? `${cancelReasonChip}: ${cancelCustomNote.trim()}`
      : cancelReasonChip;
    try {
      const res = await callWaiterApi('cancel_dine_in_kot_item', {
        itemId: cancelModalItem.id,
        cancelQty,
        reason
      });
      if (res?.session) {
        setSessions(prev => applyRealtimeRowDelta(prev, { eventType: 'UPSERT', new: res.session }, 'id'));
      }
      setKotItems(prev => {
        let next = prev;
        if (res?.remainingItem) {
          next = applyRealtimeRowDelta(next, { eventType: 'UPDATE', new: res.remainingItem }, 'id');
        }
        if (res?.cancelledItem) {
          next = applyRealtimeRowDelta(next, { eventType: 'UPSERT', new: res.cancelledItem }, 'id');
        }
        return next;
      });
      showNotice(`✓ Cancelled ${cancelQty}x ${cancelModalItem.item_name}`);
      setCancelModalItem(null);
    } catch (err) {
      showNotice(err.message);
    } finally {
      setIsCancellingItem(false);
    }
  };

  const handleTakeoverTable = useCallback(async (sessionId) => {
    try {
      const res = await callWaiterApi('takeover_dine_in_table', { sessionId });
      if (res?.session) {
        setSessions(prev => prev.map(s => (String(s.id) === String(res.session.id) ? res.session : s)));
        setKotItems(prev => prev.map(i => (
          String(i.session_id) === String(sessionId) && ['pending', 'preparing', 'ready'].includes(i.item_status)
            ? { ...i, waiter_id: authSession.waiter.id, waiter_name: authSession.waiter.name }
            : i
        )));
      }
      showNotice(`✓ Took over table — Ready alerts routed to ${authSession.waiter.name}`);
    } catch (err) {
      showNotice(err.message);
    }
  }, [authSession?.waiter?.id, authSession?.waiter?.name, callWaiterApi, showNotice]);

  const waiterId = String(authSession?.waiter?.id || '');
  const waiterName = authSession?.waiter?.name || 'Waiter';

  const myReadyItems = useMemo(() => {
    const sesMap = new Map(sessions.map(s => [String(s.id), s]));
    return kotItems
      .filter(it => !it.is_voided && it.item_status === 'ready' && String(it.waiter_id || sesMap.get(String(it.session_id))?.waiter_id || '') === waiterId)
      .toSorted((a, b) => new Date(a.ready_at || 0).getTime() - new Date(b.ready_at || 0).getTime());
  }, [kotItems, sessions, waiterId]);

  const coldFoodAlerts = useMemo(
    () => detectColdFoodAlerts(kotItems, sessions, nowMs),
    [kotItems, sessions, nowMs]
  );

  useEffect(() => {
    if (authSession?.token && authSession?.waiter?.id) {
      setNativeShiftState({
        active: true,
        role: 'waiter',
        token: authSession.token,
        userId: String(authSession.waiter.id)
      });
    } else {
      setNativeShiftState({ active: false, role: 'waiter' });
    }
  }, [authSession?.token, authSession?.waiter?.id]);

  useEffect(() => {
    if (!authSession?.token) return;
    const readyCount = myReadyItems.length;
    const statusText = readyCount > 0
      ? `SMM Waiter Active • ${readyCount} Ready to Serve`
      : 'SMM Waiter Active • Shift Connected';
    updateNativeOngoingStatus(readyCount, statusText);
  }, [authSession?.token, myReadyItems.length]);

  const selectedTable = useMemo(() => tables.find(t => t.id === selectedTableId) || null, [tables, selectedTableId]);
  const selectedSession = useMemo(() => {
    if (!selectedTable) return null;
    return sessions.find(s => (selectedTable.active_session_id && s.id === selectedTable.active_session_id) || (s.table_id === selectedTable.id && ['open', 'billed'].includes(s.status))) || null;
  }, [sessions, selectedTable]);

  useModalScrollLock(Boolean(selectedTable || cancelModalItem));

  const openTableSheet = useCallback((tableId) => {
    setSelectedTableId(tableId);
    setCart([]);
    setMenuSearch('');
    setMenuCatFilter('all');
    setMenuDietFilter('all');
    setShowCategoryGrid(false);
    setIsCartExpanded(false);
    setShowFiredRounds(false);
  }, []);

  const closeTableSheet = useCallback(() => {
    setSelectedTableId(null);
    setShowCategoryGrid(false);
    setIsCartExpanded(false);
    setShowFiredRounds(false);
  }, []);

  const selectMenuCategory = useCallback((catId) => {
    setMenuCatFilter(catId);
    setMenuSearch('');
    setShowCategoryGrid(false);
    if (menuPaneRef.current) menuPaneRef.current.scrollTop = 0;
  }, []);

  const categoryMeta = useMemo(() => {
    const knownIds = new Set(categories.map(c => String(c.id)));
    const catById = new Map(categories.map(c => [String(c.id), c]));
    const countByCatId = new Map();
    let uncategorizedCount = 0;
    for (const item of menuItems) {
      const cid = String(item?.category_id || '');
      if (cid && knownIds.has(cid)) {
        countByCatId.set(cid, (countByCatId.get(cid) || 0) + 1);
      } else {
        uncategorizedCount += 1;
      }
    }
    return { knownIds, catById, countByCatId, uncategorizedCount };
  }, [categories, menuItems]);

  const dishCatIdByDishId = useMemo(() => {
    const map = new Map();
    for (const item of menuItems) {
      const cid = String(item?.category_id || '');
      map.set(String(item.id), cid && categoryMeta.knownIds.has(cid) ? cid : '__other__');
    }
    return map;
  }, [menuItems, categoryMeta.knownIds]);

  const cartSummary = useMemo(() => {
    let totalQty = 0;
    let totalAmount = 0;
    const qtyByKey = new Map();
    const qtyByDishId = new Map();
    const qtyByCatId = new Map();
    for (const line of cart) {
      const qty = Number(line.qty) || 0;
      if (qty <= 0) continue;
      totalQty += qty;
      totalAmount += (Number(line.unitPrice) || 0) * qty;
      qtyByKey.set(line.key, (qtyByKey.get(line.key) || 0) + qty);
      const dId = String(line.menuItemId || '');
      if (dId) {
        qtyByDishId.set(dId, (qtyByDishId.get(dId) || 0) + qty);
        const cid = dishCatIdByDishId.get(dId) || '__other__';
        qtyByCatId.set(cid, (qtyByCatId.get(cid) || 0) + qty);
      }
    }
    return { totalQty, totalAmount, qtyByKey, qtyByDishId, qtyByCatId };
  }, [cart, dishCatIdByDishId]);

  const categoryEntries = useMemo(() => {
    const entries = [
      {
        id: 'all',
        name: 'All',
        gridName: 'All Dishes',
        emoji: '🍽️',
        image: '',
        tint: '#EDE5D8',
        count: menuItems.length,
        inCart: cartSummary.totalQty
      },
      ...categories.map(c => ({
        id: c.id,
        name: c.name,
        gridName: c.name,
        emoji: c.emoji || '🍽️',
        image: c.image || '',
        tint: c.tint || '',
        count: categoryMeta.countByCatId.get(String(c.id)) || 0,
        inCart: cartSummary.qtyByCatId.get(String(c.id)) || 0
      }))
    ];
    if (categoryMeta.uncategorizedCount > 0) {
      entries.push({
        id: '__other__',
        name: 'Other',
        gridName: 'Other Dishes',
        emoji: '🍽️',
        image: '',
        tint: '',
        count: categoryMeta.uncategorizedCount,
        inCart: cartSummary.qtyByCatId.get('__other__') || 0
      });
    }
    return entries;
  }, [categories, menuItems.length, categoryMeta.countByCatId, categoryMeta.uncategorizedCount, cartSummary.totalQty, cartSummary.qtyByCatId]);

  const menuViewData = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    const activeCatKey = String(menuCatFilter || 'all');
    const isVegItem = (item) => (item?.diet ? String(item.diet).toLowerCase() === 'veg' : Boolean(item?.is_veg));
    const matchesDiet = (item) => {
      if (menuDietFilter === 'all') return true;
      const hasDiet = Boolean(item?.diet) || typeof item?.is_veg === 'boolean';
      if (!hasDiet) return false;
      return menuDietFilter === 'veg' ? isVegItem(item) : !isVegItem(item);
    };
    const matchesQuery = (item) => {
      if (!matchesDiet(item)) return false;
      if (!q) return true;
      const cid = String(item?.category_id || '');
      const catName = String(categoryMeta.catById.get(cid)?.name || '').toLowerCase();
      return (
        String(item?.name || '').toLowerCase().includes(q) ||
        String(item?.short_desc || '').toLowerCase().includes(q) ||
        String(item?.kot_station || '').toLowerCase().includes(q) ||
        catName.includes(q)
      );
    };

    const groupItemsByCategory = (itemsList) => {
      const byCat = new Map();
      const otherItems = [];
      for (const item of itemsList) {
        const cid = String(item?.category_id || '');
        if (cid && categoryMeta.knownIds.has(cid)) {
          if (!byCat.has(cid)) byCat.set(cid, []);
          byCat.get(cid).push(item);
        } else {
          otherItems.push(item);
        }
      }
      const grouped = [];
      for (const cat of categories) {
        const list = byCat.get(String(cat.id));
        if (list && list.length > 0) {
          grouped.push({
            id: String(cat.id),
            name: cat.name,
            emoji: cat.emoji || '🍽️',
            items: list
          });
        }
      }
      if (otherItems.length > 0) {
        grouped.push({
          id: '__other__',
          name: 'Other Dishes',
          emoji: '🍽️',
          items: otherItems
        });
      }
      return grouped;
    };

    if (q) {
      const allMatched = menuItems.filter(matchesQuery);
      if (activeCatKey === 'all') {
        return {
          mode: 'grouped',
          sections: groupItemsByCategory(allMatched),
          primaryItems: [],
          otherItems: [],
          totalCount: allMatched.length
        };
      }
      const primaryItems = [];
      const otherItems = [];
      for (const item of allMatched) {
        const cid = dishCatIdByDishId.get(String(item.id)) || '__other__';
        if (cid === activeCatKey) primaryItems.push(item);
        else otherItems.push(item);
      }
      return {
        mode: 'filtered',
        sections: [],
        primaryItems,
        otherItems,
        totalCount: primaryItems.length + otherItems.length
      };
    }

    if (activeCatKey === 'all') {
      const filteredAll = menuItems.filter(matchesDiet);
      return {
        mode: 'grouped',
        sections: groupItemsByCategory(filteredAll),
        primaryItems: [],
        otherItems: [],
        totalCount: filteredAll.length
      };
    }

    const primaryItems = menuItems.filter(item => (
      (dishCatIdByDishId.get(String(item.id)) || '__other__') === activeCatKey && matchesDiet(item)
    ));
    return {
      mode: 'filtered',
      sections: [],
      primaryItems,
      otherItems: [],
      totalCount: primaryItems.length
    };
  }, [menuSearch, menuCatFilter, menuDietFilter, menuItems, categories, categoryMeta, dishCatIdByDishId]);

  const addCartItem = (dish, portion = null, variant = null) => {
    if (!dish || dish.is_available === false) return;
    const variantLabel = variant?.label || variant?.name || '';
    const unitPrice = resolveDineInDishPrice(dish, null, portion?.key || null, variantLabel || null);
    const sub = portion?.label || variantLabel || '';
    const itemName = sub ? `${dish.name} (${sub})` : dish.name;
    const key = `${dish.id}::${sub || 'std'}`;
    const station = normalizeKotStation(dish.kot_station || 'Main Kitchen');
    setCart(prev => {
      const idx = prev.findIndex(c => c.key === key && !c.notes);
      if (idx >= 0) {
        const clone = [...prev];
        clone[idx] = { ...clone[idx], qty: Math.min(99, clone[idx].qty + 1) };
        return clone;
      }
      return [...prev, {
        key,
        menuItemId: dish.id,
        itemName,
        unitPrice,
        qty: 1,
        notes: '',
        station,
        portionKey: portion?.key || null,
        portionLabel: portion?.label || '',
        variantLabel
      }];
    });
  };

  const decrementCartItem = (dish, portion = null, variant = null) => {
    if (!dish) return;
    const variantLabel = variant?.label || variant?.name || '';
    const sub = portion?.label || variantLabel || '';
    const key = `${dish.id}::${sub || 'std'}`;
    setCart(prev => {
      let targetIdx = prev.findIndex(c => c.key === key && !c.notes);
      if (targetIdx < 0) {
        for (let i = prev.length - 1; i >= 0; i -= 1) {
          if (prev[i].key === key) {
            targetIdx = i;
            break;
          }
        }
      }
      if (targetIdx < 0) return prev;
      return prev
        .map((item, idx) => (idx === targetIdx ? { ...item, qty: item.qty - 1 } : item))
        .filter(item => item.qty > 0);
    });
  };

  const handleFireWaiterKot = async () => {
    if (!selectedTable || cart.length === 0 || isFiring) return;
    setIsFiring(true);
    try {
      const res = await callWaiterApi('fire_waiter_kot', {
        tableId: selectedTable.id,
        items: cart
      });
      if (res?.table) setTables(prev => applyRealtimeRowDelta(prev, { eventType: 'UPDATE', new: res.table }));
      if (res?.session) setSessions(prev => applyRealtimeRowDelta(prev, { eventType: 'UPSERT', new: res.session }));
      if (res?.createdBatch) setKotBatches(prev => applyRealtimeRowDelta(prev, { eventType: 'INSERT', new: res.createdBatch }));
      if (Array.isArray(res?.createdItems)) {
        res.createdItems.forEach(it => prevItemsStatusRef.current.set(String(it.id), it.item_status));
        setKotItems(prev => {
          let next = prev;
          for (const it of res.createdItems) next = applyRealtimeRowDelta(next, { eventType: 'INSERT', new: it });
          return next;
        });
      }
      const nextRound = res?.roundNumber || 1;
      setCart([]);
      closeTableSheet();
      showNotice(`${selectedTable.table_number} • Round ${nextRound} Sent to Kitchen`);
    } catch (err) {
      showNotice(err.message);
    } finally {
      setIsFiring(false);
    }
  };

  if (!authSession) {
    const keypadKeys = [
      { digit: '1', sub: '\u00A0' },
      { digit: '2', sub: 'ABC' },
      { digit: '3', sub: 'DEF' },
      { digit: '4', sub: 'GHI' },
      { digit: '5', sub: 'JKL' },
      { digit: '6', sub: 'MNO' },
      { digit: '7', sub: 'PQRS' },
      { digit: '8', sub: 'TUV' },
      { digit: '9', sub: 'WXYZ' }
    ];
    return (
      <div className="wt-ios-lock-overlay">
        <div className="wt-ios-glow" aria-hidden="true" />
        <div className="wt-ios-wrap">
          <div className="wt-ios-badge">
            <Shield size={14} />
            <span>SMM Taj Imperia • FoodBliz Waiter</span>
          </div>
          <h1 className="wt-ios-title">Enter passcode</h1>
          <p className={`wt-ios-subtitle ${pinError ? 'is-error' : ''} ${isLoggingIn ? 'is-verifying' : ''}`}>
            {pinError || (isLoggingIn ? 'Verifying 4-digit Waiter PIN...' : 'Enter your 4-digit floor passcode')}
          </p>

          <div
            className={`wt-ios-dots ${pinError ? 'is-error' : ''} ${isLoggingIn ? 'is-verifying' : ''}`}
            aria-label="Passcode digits"
          >
            {[0, 1, 2, 3].map(idx => (
              <span key={idx} className={`wt-ios-dot ${pinDigits.length > idx ? 'is-filled' : ''}`} />
            ))}
          </div>

          <div className="wt-ios-keypad" aria-label="Waiter PIN keypad">
            {keypadKeys.map(k => (
              <button
                key={k.digit}
                type="button"
                className="wt-ios-key"
                disabled={isLoggingIn}
                onClick={() => handleDigitTap(k.digit)}
              >
                <span className="wt-key-digit">{k.digit}</span>
                <span className="wt-key-sub">{k.sub}</span>
              </button>
            ))}

            <div className="wt-ios-key-spacer" />
            <button
              type="button"
              className="wt-ios-key"
              disabled={isLoggingIn}
              onClick={() => handleDigitTap('0')}
            >
              <span className="wt-key-digit">0</span>
              <span className="wt-key-sub">{'\u00A0'}</span>
            </button>
            <button
              type="button"
              className="wt-ios-key wt-ios-key-action"
              disabled={isLoggingIn}
              onClick={() => {
                setPinError('');
                setPinDigits(p => p.slice(0, -1));
              }}
            >
              Delete
            </button>
          </div>

          <button
            type="button"
            className="wt-ios-hint"
            onClick={() => {
              if (!isLoggingIn) {
                setPinDigits('');
                setPinError('');
              }
            }}
          >
            <Lock size={12} />
            <span>{pinDigits.length > 0 ? 'Tap to clear digits • Protected by 4-Digit Waiter PIN' : 'Protected by 4-Digit Waiter Floor PIN'}</span>
          </button>
        </div>
      </div>
    );
  }

  const visibleTables = tables.filter(t => sectionFilter === 'all' || String(t.section_id) === String(sectionFilter));
  const sessionByTableId = useMemo(() => {
    const map = new Map();
    for (const tbl of tables) {
      const ses = sessions.find(
        s => (tbl.active_session_id && s.id === tbl.active_session_id) ||
          (s.table_id === tbl.id && ['open', 'billed'].includes(s.status))
      );
      if (ses) map.set(String(tbl.id), ses);
    }
    return map;
  }, [tables, sessions]);

  const myTables = tables.filter(t => {
    const ses = sessionByTableId.get(String(t.id));
    return ses && String(ses.waiter_id || '') === waiterId;
  });

  const freeTablesCount = tables.filter(t => !sessionByTableId.has(String(t.id)) && t.status !== 'billed').length;
  const occupiedTablesCount = Math.max(0, tables.length - freeTablesCount);

  const groupedTableSections = useMemo(() => {
    const bySec = new Map();
    for (const t of visibleTables) {
      const key = String(t.section_id || 'other');
      if (!bySec.has(key)) bySec.set(key, []);
      bySec.get(key).push(t);
    }
    const ordered = [];
    for (const sec of sections) {
      const list = bySec.get(String(sec.id));
      if (list && list.length > 0) {
        ordered.push({ id: sec.id, name: sec.name, tables: list });
        bySec.delete(String(sec.id));
      }
    }
    for (const [key, list] of bySec.entries()) {
      ordered.push({ id: key, name: 'Other Tables', tables: list });
    }
    return ordered;
  }, [sections, visibleTables]);

  const selectedSessionItems = selectedSession
    ? kotItems.filter(i => String(i.session_id) === String(selectedSession.id) && (!i.is_voided || i.item_status === 'cancelled'))
    : [];
  const selectedSessionBatches = selectedSession ? kotBatches.filter(b => String(b.session_id) === String(selectedSession.id)) : [];
  const selectedRounds = sortKdsSessionRounds(selectedSessionItems, selectedSessionBatches, { includeCancelled: true });
  const ownedByOtherWaiter = Boolean(selectedSession?.waiter_id && String(selectedSession.waiter_id) !== waiterId);
  const firedSummary = (() => {
    let totalItems = 0;
    let readyCount = 0;
    for (const r of selectedRounds) {
      for (const it of r.items) {
        if (it.item_status !== 'cancelled') {
          totalItems += Number(it.qty) || 1;
          if (it.item_status === 'ready') readyCount += 1;
        }
      }
    }
    return { totalItems, readyCount };
  })();
  const activeCategoryObj = menuCatFilter !== 'all' ? categoryMeta.catById.get(String(menuCatFilter)) : null;
  const activeCategoryLabel = menuCatFilter === 'all'
    ? 'All Categories'
    : (menuCatFilter === '__other__' ? 'Other Dishes' : (activeCategoryObj?.name || 'Menu'));
  const cartOpen = isCartExpanded && cart.length > 0;

  const renderOptionControl = (dish, { keyId, label, price, portionArg = null, variantArg = null }) => {
    const optKey = `${dish.id}::${label || 'std'}`;
    const qty = cartSummary.qtyByKey.get(optKey) || 0;
    const priceLabel = formatRs(price);
    if (qty > 0) {
      return (
        <div key={keyId} className="wt-opt-stepper">
          <div className="wt-opt-stepper-meta">
            <span>{label}</span>
            <span>{priceLabel}</span>
          </div>
          <div className="wt-opt-stepper-ctrl">
            <button
              type="button"
              className="wt-opt-step-btn"
              onClick={() => decrementCartItem(dish, portionArg, variantArg)}
              aria-label={`Remove ${dish.name} ${label}`}
            >
              <Minus size={11} />
            </button>
            <span className="wt-opt-step-qty">{qty}</span>
            <button
              type="button"
              className="wt-opt-step-btn"
              onClick={() => addCartItem(dish, portionArg, variantArg)}
              aria-label={`Add ${dish.name} ${label}`}
            >
              <Plus size={11} />
            </button>
          </div>
        </div>
      );
    }
    return (
      <button key={keyId} type="button" className="wt-opt-btn" onClick={() => addCartItem(dish, portionArg, variantArg)}>
        <span className="wt-opt-btn-label">{label}</span>
        <span className="wt-opt-btn-price">{priceLabel}</span>
      </button>
    );
  };

  const renderMenuDishCard = (dish, showCatTag = false) => {
    const isOos = dish.is_available === false;
    const pv = dish.portion_variants;
    const hasPortions = Boolean(pv?.enabled && Array.isArray(pv.portions) && pv.portions.length > 0);
    const availablePortions = hasPortions ? pv.portions.filter(p => p.inStock !== false) : [];
    const variants = Array.isArray(dish.variants) ? dish.variants.filter(v => v && (v.label || v.name)) : [];
    const hasMultiOptions = (hasPortions && availablePortions.length > 0) || (!hasPortions && variants.length > 0);
    const dishCartTotal = cartSummary.qtyByDishId.get(String(dish.id)) || 0;
    const stdQty = cartSummary.qtyByKey.get(`${dish.id}::std`) || 0;
    const displayPrice = resolveDineInDishPrice(dish);
    const catInfo = showCatTag ? categoryMeta.catById.get(String(dish.category_id || '')) : null;
    const hasDietInfo = Boolean(dish.diet) || typeof dish.is_veg === 'boolean';
    const isVegDish = dish.diet ? String(dish.diet).toLowerCase() === 'veg' : Boolean(dish.is_veg);
    const effectiveOos = isOos || (hasPortions && availablePortions.length === 0);

    return (
      <div
        key={dish.id}
        className={`wt-menu-item-card ${hasMultiOptions && !effectiveOos ? 'is-multi-opt' : 'is-single-row'} ${effectiveOos ? 'is-out-of-stock' : ''} ${dishCartTotal > 0 && !effectiveOos ? 'is-in-cart' : ''}`}
      >
        <div className="wt-menu-item-left">
          <div className="wt-menu-thumb-wrap">
            {dish.image_url ? (
              <img src={dish.image_url} alt="" className="wt-menu-thumb" loading="lazy" />
            ) : (
              <div className="wt-menu-thumb is-fallback" aria-hidden="true">
                <Utensils size={15} />
              </div>
            )}
            {hasDietInfo && (
              <span className={`wt-diet-mark is-thumb-corner ${isVegDish ? 'is-veg' : 'is-nonveg'}`} aria-label={isVegDish ? 'Veg' : 'Non-Veg'}>
                <span className="wt-diet-dot" />
              </span>
            )}
          </div>
          <div className="wt-menu-item-info">
            <div className="wt-menu-item-title-row">
              <span className="wt-menu-item-name">{dish.name}</span>
              {hasMultiOptions && dishCartTotal > 0 && !effectiveOos && (
                <span className="wt-dish-cart-pill">{dishCartTotal}</span>
              )}
            </div>
            <div className="wt-menu-item-meta">
              {!hasPortions && variants.length === 0 && (
                <span className="wt-menu-price-strong">{formatRs(displayPrice)}</span>
              )}
              <span className="wt-station-chip">{normalizeKotStation(dish.kot_station)}</span>
              {catInfo && <span className="wt-cat-inline-tag">• {catInfo.name}</span>}
            </div>
          </div>
        </div>
        <div className={`wt-menu-item-actions ${hasMultiOptions && !effectiveOos ? 'is-opt-grid' : ''}`}>
          {effectiveOos ? (
            <span className="wt-oos-pill">OUT OF STOCK</span>
          ) : hasPortions ? availablePortions.map(p => renderOptionControl(dish, {
            keyId: p.key,
            label: p.label,
            price: resolveDineInDishPrice(dish, null, p.key || null, null),
            portionArg: p
          })) : variants.length > 0 ? variants.map(v => {
            const vLabel = v.label || v.name;
            return renderOptionControl(dish, {
              keyId: vLabel,
              label: vLabel,
              price: resolveDineInDishPrice(dish, null, null, vLabel),
              variantArg: v
            });
          }) : stdQty > 0 ? (
            <div className="wt-card-stepper">
              <button type="button" className="wt-card-step-btn" onClick={() => decrementCartItem(dish)} aria-label={`Decrease ${dish.name}`}>
                <Minus size={13} />
              </button>
              <span className="wt-card-step-qty">{stdQty}</span>
              <button type="button" className="wt-card-step-btn" onClick={() => addCartItem(dish)} aria-label={`Increase ${dish.name}`}>
                <Plus size={13} />
              </button>
            </div>
          ) : (
            <button type="button" className="wt-add-mini" onClick={() => addCartItem(dish)}>
              <Plus size={13} />
              <span>Add</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderTableCard = (tbl) => {
    const ses = sessionByTableId.get(String(tbl.id)) || null;
    const tblItems = ses ? kotItems.filter(i => String(i.session_id) === String(ses.id) && !i.is_voided) : [];
    const readyCount = tblItems.filter(i => i.item_status === 'ready').length;
    const statusCls = tbl.status === 'billed' ? 'is-billed' : (ses ? 'is-occupied' : 'is-free');
    const isMine = Boolean(ses && String(ses.waiter_id || '') === waiterId);
    const liveTotal = Number(ses?.grand_total || ses?.subtotal || 0);
    return (
      <button key={tbl.id} type="button" className={`wt-table-card ${statusCls}`} onClick={() => openTableSheet(tbl.id)}>
        <div className="wt-table-card-top">
          <div className="wt-table-num-row">
            <span className="wt-status-dot" />
            <span className="wt-table-num">{tbl.table_number}</span>
          </div>
          {ses ? (
            <span className={`wt-chip ${isMine ? 'is-you' : 'is-other'}`}>
              {tbl.status === 'billed' ? 'Bill Printed' : (isMine ? 'You' : (ses.waiter_name || 'Occupied'))}
            </span>
          ) : (
            <span className="wt-chip is-free-pill">Free</span>
          )}
        </div>
        <div className="wt-table-card-foot">
          {ses ? (
            <>
              <span className={`wt-table-progress ${readyCount > 0 ? 'has-ready' : ''}`}>
                {readyCount > 0 ? `${readyCount} Ready / ${tblItems.length}` : `${tblItems.length} Items`}
              </span>
              {liveTotal > 0 && <span className="wt-table-amt">{formatRs(liveTotal)}</span>}
            </>
          ) : (
            <>
              <span>{tbl.capacity || 4} Seats</span>
              <span className="wt-table-cta-hint">Tap to order</span>
            </>
          )}
        </div>
      </button>
    );
  };

  return (
    <div className="wt-shell" data-wt-theme={wtTheme}>
      {/* SINGLE CLEAN TOP HEADER BAR (Matching Kitchen Inside & Admin Header) */}
      <header className="wt-topbar">
        <div className="wt-topbar-inner">
          <div className="wt-brand">
            <div className="wt-logo-bubble">
              <img src="/images/taj-logo.png?v=3" alt="SMM Taj Imperia" />
            </div>
            <div className="wt-brand-copy">
              <div className="wt-brand-title">
                <span>SMM Taj</span> <span className="wt-brand-gold">Imperia</span>
              </div>
              <div className="wt-brand-sub-tag">Captain • {waiterName}</div>
            </div>
          </div>

          {/* Center Floating White Pill Section Switcher (Matches .kds-channel-switcher & Admin Switcher) */}
          {sections.length > 0 && (
            <nav className="wt-section-switcher" aria-label="Floor Section Switcher">
              <button
                type="button"
                className={`wt-switch-btn ${sectionFilter === 'all' ? 'active' : ''}`}
                onClick={() => { setSectionFilter('all'); setActiveTab('tables'); }}
              >
                <Layers size={14} />
                <span>All Floors</span>
                <span className="wt-sw-badge is-neutral">{tables.length}</span>
              </button>
              {sections.map(sec => {
                const countInSec = tables.filter(t => String(t.section_id) === String(sec.id)).length;
                const occInSec = tables.filter(t => String(t.section_id) === String(sec.id) && sessionByTableId.has(String(t.id))).length;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    className={`wt-switch-btn ${String(sectionFilter) === String(sec.id) ? 'active' : ''}`}
                    onClick={() => { setSectionFilter(sec.id); setActiveTab('tables'); }}
                  >
                    <span>{sec.name}</span>
                    <span className={`wt-sw-badge ${occInSec > 0 ? 'is-occupied' : 'is-neutral'}`}>
                      {occInSec > 0 ? `${occInSec}/${countInSec}` : countInSec}
                    </span>
                  </button>
                );
              })}
            </nav>
          )}

          {/* Right Status Island + Circular Utility Controls */}
          <div className="wt-topbar-right">
            <div
              className="wt-status-island"
              title={alertsLive ? (wakeLocked ? 'Realtime Waiter Alerts active • Screen Awake' : 'Realtime Waiter Alerts active') : 'Connecting...'}
            >
              <span className={`wt-status-dot-live ${alertsLive ? '' : 'is-warn'}`} />
              <span>{alertsLive ? 'Alerts Live' : 'Connecting...'}</span>
              {wakeLocked && <span className="wt-awake-tag">• Awake</span>}
            </div>

            <button
              type="button"
              className="wt-circle-btn"
              onClick={() => { unlockPortalAudio(); playWaiterReadyDoubleChime(); showNotice('🔔 Ready chime tested'); }}
              title="Test Ready chime"
              aria-label="Test chime"
            >
              <Volume2 size={16} />
            </button>
            <button
              type="button"
              className="wt-circle-btn"
              onClick={() => loadBootstrap(authSession)}
              title="Sync tables"
              aria-label="Sync tables"
            >
              <RefreshCw size={16} />
            </button>
            <button
              type="button"
              className="wt-circle-btn"
              onClick={() => setWtTheme(t => (t === 'light' ? 'olive-dark' : 'light'))}
              title={wtTheme === 'light' ? 'Switch to FoodBliz Charcoal Dark' : 'Switch to FoodBliz Warm Ivory'}
              aria-label="Toggle waiter theme"
            >
              {wtTheme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            </button>
            <button
              type="button"
              className="wt-circle-btn is-lock"
              onClick={clearWaiterSession}
              title="Lock / Switch Waiter"
              aria-label="Switch waiter"
            >
              <Lock size={16} />
            </button>
          </div>
        </div>
      </header>

      {/* FLOATING WHITE ROUNDED CAPSULE NAVIGATION (Left Rail on Desktop, Floating Bottom Capsule on Mobile) */}
      <nav className="wt-floating-rail" aria-label="Waiter Floor Navigation">
        <div className="wt-floating-capsule">
          <button
            type="button"
            className={`wt-rail-btn ${activeTab === 'tables' ? 'active' : ''}`}
            onClick={() => setActiveTab('tables')}
            title="All Floor Tables"
          >
            <span className="wt-rail-bubble">
              <LayoutGrid size={19} />
              {occupiedTablesCount > 0 && <span className="wt-rail-badge is-olive">{occupiedTablesCount}</span>}
            </span>
            <span className="wt-rail-label">Tables</span>
          </button>

          <button
            type="button"
            className={`wt-rail-btn ${activeTab === 'ready' ? 'active' : ''}`}
            onClick={() => setActiveTab('ready')}
            title="Dishes Ready at Kitchen Pass"
          >
            <span className="wt-rail-bubble">
              <Bell size={19} />
              {myReadyItems.length > 0 && <span className="wt-rail-badge is-danger">{myReadyItems.length}</span>}
            </span>
            <span className="wt-rail-label">Ready</span>
          </button>

          <button
            type="button"
            className={`wt-rail-btn ${activeTab === 'my-tables' ? 'active' : ''}`}
            onClick={() => setActiveTab('my-tables')}
            title="Tables Assigned to You"
          >
            <span className="wt-rail-bubble">
              <ClipboardList size={19} />
              {myTables.length > 0 && <span className="wt-rail-badge is-muted">{myTables.length}</span>}
            </span>
            <span className="wt-rail-label">My Tables</span>
          </button>
        </div>
      </nav>

      {/* MAIN WORKSPACE STAGE */}
      <main className="wt-main">
        {toastMsg && (
          <div className="wt-toast-pill" role="status">
            {toastMsg}
          </div>
        )}

        {readyBanner && (
          <div className="wt-ready-toast" role="alert">
            <div className="wt-ready-toast-copy">
              <Bell size={16} />
              <span>TABLE {readyBanner.tableLabel} — {readyBanner.qty}x {readyBanner.itemName} READY TO SERVE</span>
            </div>
            <button type="button" className="wt-ready-toast-btn" onClick={() => handleMarkItemServed(readyBanner.itemId)}>
              Picked Up
            </button>
          </div>
        )}

        {coldFoodAlerts.length > 0 && (
          <div className="wt-cold-strip" role="alert">
            <AlertTriangle size={15} />
            <strong>Waiting at Kitchen Pass (3m+):</strong>
            {coldFoodAlerts.slice(0, 3).map(a => (
              <span key={a.id} className="wt-cold-chip">Table {a.table_label} • {a.qty}x {a.item_name} ({a.elapsedMins}m)</span>
            ))}
          </div>
        )}

        {/* FOODBLIZ HERO SUMMARY BANNER (Visible only in My Tables tab) */}
        {activeTab === 'my-tables' && (
          <section className="wt-hero-banner" aria-label="Floor Service Snapshot">
            <div className="wt-hero-left">
              <div className="wt-hero-eyebrow">FLOOR SERVICE • CAPTAIN {String(waiterName).toUpperCase()}</div>
              <div className="wt-hero-stats">
                <div className="wt-hero-stat">
                  <span className="wt-hero-stat-label">Free Tables</span>
                  <span className="wt-hero-stat-val">{freeTablesCount}</span>
                </div>
                <div className="wt-hero-stat">
                  <span className="wt-hero-stat-label">Occupied</span>
                  <span className="wt-hero-stat-val">{occupiedTablesCount}</span>
                </div>
                <div className="wt-hero-stat">
                  <span className="wt-hero-stat-label">My Tables</span>
                  <span className="wt-hero-stat-val">{myTables.length}</span>
                </div>
                <div className="wt-hero-stat">
                  <span className="wt-hero-stat-label">Ready at Pass</span>
                  <span className={`wt-hero-stat-val ${myReadyItems.length > 0 ? 'is-lime' : ''}`}>{myReadyItems.length}</span>
                </div>
              </div>
            </div>

            <div className="wt-hero-actions">
              {myReadyItems.length > 0 ? (
                <button type="button" className="wt-hero-btn is-primary" onClick={() => setActiveTab('ready')}>
                  <Bell size={14} />
                  <span>Serve {myReadyItems.length} Ready</span>
                </button>
              ) : (
                <button type="button" className="wt-hero-btn" onClick={() => setActiveTab('tables')}>
                  <ClipboardList size={14} />
                  <span>All Tables</span>
                </button>
              )}
            </div>
          </section>
        )}

        {activeTab === 'tables' && (
          <div className="wt-sections-stack">
            {visibleTables.length === 0 ? (
              <div className="wt-empty-card">
                <div className="wt-empty-icon-wrap">
                  <LayoutGrid size={26} />
                </div>
                <h2>No Tables in This Section</h2>
                <p>Switch to All Floors above or add tables in Admin → Dine-In → Tables.</p>
              </div>
            ) : groupedTableSections.map(group => (
              <section key={group.id} className="wt-floor-section-card">
                <div className="wt-section-head">
                  <div className="wt-section-title-wrap">
                    <h2 className="wt-section-title">{group.name}</h2>
                    <span className="wt-section-count">{group.tables.length} Tables</span>
                  </div>
                </div>
                <div className="wt-table-grid">
                  {group.tables.map(renderTableCard)}
                </div>
              </section>
            ))}
          </div>
        )}

        {activeTab === 'ready' && (
          <div className="wt-cards-stack">
            {myReadyItems.length === 0 ? (
              <div className="wt-empty-card">
                <div className="wt-empty-icon-wrap">
                  <CheckCircle2 size={28} />
                </div>
                <h2>No Dishes Waiting at Pass</h2>
                <p>When Kitchen taps Ready on any dish you fired, this screen chimes and vibrates immediately.</p>
              </div>
            ) : myReadyItems.map(it => {
              const ses = sessions.find(s => String(s.id) === String(it.session_id));
              return (
                <article key={it.id} className="wt-ready-card">
                  <div className="wt-ready-card-left">
                    <div className="wt-ready-pill">
                      TABLE {ses?.table_label || '--'} • Ready {formatAgoLabel(it.ready_at, nowMs)}
                    </div>
                    <div className="wt-ready-dish-row">
                      <span className="wt-qty-badge">{it.qty}</span>
                      <span className="wt-ready-dish-name">{it.item_name}</span>
                    </div>
                    {it.notes && <div className="wt-dish-note">Note: {it.notes}</div>}
                  </div>
                  <button type="button" className="wt-pickup-btn" onClick={() => handleMarkItemServed(it.id)}>
                    Picked Up
                  </button>
                </article>
              );
            })}
          </div>
        )}

        {activeTab === 'my-tables' && (
          <div className="wt-my-tables-grid">
            {myTables.length === 0 ? (
              <div className="wt-empty-card" style={{ gridColumn: '1 / -1' }}>
                <div className="wt-empty-icon-wrap">
                  <ClipboardList size={28} />
                </div>
                <h2>No Open Tables Assigned Yet</h2>
                <p>You do not have any open tables yet. Tap any free table to punch an order.</p>
              </div>
            ) : myTables.map(tbl => {
              const ses = sessionByTableId.get(String(tbl.id));
              const items = kotItems.filter(i => String(i.session_id) === String(ses?.id) && (!i.is_voided || i.item_status === 'cancelled'));
              const rounds = sortKdsSessionRounds(items, kotBatches.filter(b => String(b.session_id) === String(ses?.id)), { includeCancelled: true });
              return (
                <article key={tbl.id} className="wt-my-table-card">
                  <div className="wt-my-table-head">
                    <div className="wt-my-table-title-wrap">
                      <strong>Table {tbl.table_number}</strong>
                      <span className="wt-chip is-you">{tbl.status === 'billed' ? 'Bill Printed' : 'Request Bill Ready'}</span>
                    </div>
                    <strong className="wt-my-table-total">{formatRs(ses?.grand_total || ses?.subtotal || 0)}</strong>
                  </div>
                  <div className="wt-my-table-body">
                    {rounds.map(r => (
                      <div key={r.roundNumber} className={`wt-round-block ${r.allReadyOrServed ? 'is-dimmed' : ''}`}>
                        <div className="wt-round-label">ROUND {r.roundNumber}</div>
                        {r.items.map(it => {
                          const isCancelled = it.item_status === 'cancelled';
                          return (
                            <div key={it.id} className="wt-round-item-row">
                              <span className={isCancelled ? 'wt-item-struck' : 'wt-round-item-name'}>{it.qty}x {it.item_name}</span>
                              <span className={`wt-chip is-${it.item_status}`}>{it.item_status.toUpperCase()}</span>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                  <div className="wt-my-table-foot">
                    <button type="button" className="wt-btn-add-round" onClick={() => openTableSheet(tbl.id)}>
                      <Plus size={15} />
                      <span>Add Round</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {selectedTable && (
        <div
          className="wt-sheet-backdrop"
          data-scroll-lock-overlay="open"
          onClick={(e) => { if (e.target === e.currentTarget) closeTableSheet(); }}
        >
          <div className="wt-sheet" role="dialog" aria-modal="true" aria-label={`Table ${selectedTable.table_number} Order`}>
            <div className="wt-sheet-handle" aria-hidden="true" />
            <div className="wt-sheet-head">
              <div className="wt-sheet-head-copy">
                <div className="wt-sheet-title">
                  Table {selectedTable.table_number} • {selectedSession ? `Round ${(selectedSession.current_round || 1) + 1}` : 'Round 1'}
                </div>
                <div className="wt-sheet-sub">
                  {selectedSession ? `Captain: ${selectedSession.waiter_name || 'Staff'}` : 'Opening fresh session'}
                </div>
              </div>
              <div className="wt-sheet-head-right">
                {ownedByOtherWaiter && selectedSession && (
                  <button type="button" className="wt-add-mini is-takeover" onClick={() => handleTakeoverTable(selectedSession.id)}>
                    <UserCheck size={13} /> Take Over Table
                  </button>
                )}
                <button type="button" className="wt-close-circle" onClick={closeTableSheet} aria-label="Close table drawer">✕</button>
              </div>
            </div>

            {selectedRounds.length > 0 && (
              <div className="wt-fired-section">
                <button
                  type="button"
                  className={`wt-fired-toggle-bar ${showFiredRounds ? 'is-open' : ''}`}
                  onClick={() => setShowFiredRounds(v => !v)}
                  aria-expanded={showFiredRounds}
                >
                  <span className="wt-fired-toggle-left">
                    <span className="wt-box-label is-inline">FIRED ({firedSummary.totalItems})</span>
                    {firedSummary.readyCount > 0 && (
                      <span className="wt-fired-ready-badge">{firedSummary.readyCount} Ready</span>
                    )}
                    <span className="wt-fired-toggle-hint">Tap to view / cancel</span>
                  </span>
                  {showFiredRounds ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>
                {showFiredRounds && (
                  <div className="wt-fired-drawer">
                    <div className="wt-sheet-box is-fired-inside">
                      <div className="wt-box-label">ALREADY FIRED ROUNDS</div>
                      {selectedRounds.map(r => (
                        <div key={r.roundNumber} className="wt-fired-round">
                          <div className="wt-fired-round-title">Round {r.roundNumber}</div>
                          {r.items.map(it => {
                            const isCancelled = it.item_status === 'cancelled';
                            const canCancel = canWaiterCancelKotItem(it);
                            return (
                              <div key={it.id} className="wt-fired-item-row">
                                <span className={isCancelled ? 'wt-item-struck' : 'wt-fired-item-name'}>
                                  {it.qty}x {it.item_name}
                                  {isCancelled && <span className="wt-cancelled-inline"> • Cancelled</span>}
                                </span>
                                <div className="wt-fired-item-actions">
                                  <span className={`wt-chip is-${it.item_status}`}>{it.item_status}</span>
                                  {!isCancelled && canCancel && (
                                    <button type="button" className="wt-cancel-mini-btn" onClick={() => openCancelModal(it)}>
                                      <XCircle size={12} /> Cancel
                                    </button>
                                  )}
                                  {!isCancelled && !canCancel && (
                                    <span className="wt-lock-void-hint">Already Ready/Served — Ask Cashier to Void</span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="wt-sheet-controls">
              <div className="wt-search-wrap">
                <Search size={15} className="wt-search-icon" />
                <input
                  type="text"
                  value={menuSearch}
                  onChange={(e) => {
                    setMenuSearch(e.target.value);
                    if (showCategoryGrid) setShowCategoryGrid(false);
                  }}
                  placeholder="Search Dine-In menu..."
                  className="wt-search-input"
                />
                {menuSearch && (
                  <button
                    type="button"
                    className="wt-search-clear"
                    onClick={() => setMenuSearch('')}
                    aria-label="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              {categories.length > 0 && (
                <button
                  type="button"
                  className={`wt-all-cats-btn ${showCategoryGrid ? 'active' : ''}`}
                  onClick={() => setShowCategoryGrid(v => !v)}
                  aria-expanded={showCategoryGrid}
                  title="Show all categories grid"
                >
                  <LayoutGrid size={14} />
                  <span>{showCategoryGrid ? 'Menu' : `All (${categories.length})`}</span>
                </button>
              )}
            </div>

            {showCategoryGrid && categories.length > 0 ? (
              <div className="wt-cat-grid-pane">
                <div className="wt-cat-grid-header">
                  <span>All Categories ({categories.length})</span>
                  <button type="button" className="wt-cat-grid-done" onClick={() => setShowCategoryGrid(false)}>
                    Back to Menu
                  </button>
                </div>
                <div className="wt-cat-grid">
                  {categoryEntries.map(entry => {
                    const isActive = String(menuCatFilter) === String(entry.id);
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className={`wt-cat-grid-card ${isActive ? 'active' : ''}`}
                        onClick={() => selectMenuCategory(entry.id)}
                      >
                        {entry.inCart > 0 && <span className="wt-cat-cart-dot">{entry.inCart}</span>}
                        <CategoryThumb
                          image={entry.image}
                          emoji={entry.emoji}
                          tint={wtTheme === 'light' ? entry.tint : undefined}
                          alt={entry.gridName}
                          isAll={entry.id === 'all'}
                        />
                        <span className="wt-cat-grid-name">{entry.gridName}</span>
                        <span className="wt-cat-grid-count">{entry.count} {entry.count === 1 ? 'item' : 'items'}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="wt-sheet-split">
                {categories.length > 0 && (
                  <aside className="wt-cat-rail" aria-label="Menu Categories">
                    {categoryEntries.map(entry => {
                      const isActive = String(menuCatFilter) === String(entry.id);
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          className={`wt-cat-rail-btn ${isActive ? 'active' : ''}`}
                          onClick={() => selectMenuCategory(entry.id)}
                        >
                          {entry.inCart > 0 && <span className="wt-cat-cart-dot">{entry.inCart}</span>}
                          <CategoryThumb
                            image={entry.image}
                            emoji={entry.emoji}
                            tint={wtTheme === 'light' ? entry.tint : undefined}
                            alt={entry.name}
                            isAll={entry.id === 'all'}
                          />
                          <span className="wt-cat-rail-name">{entry.name}</span>
                          <span className="wt-cat-rail-count">{entry.count}</span>
                        </button>
                      );
                    })}
                  </aside>
                )}

                <div ref={menuPaneRef} className="wt-menu-pane">
                  <div className="wt-menu-pane-head">
                    <div className="wt-diet-filter-row" role="group" aria-label="Diet Filter">
                      <button
                        type="button"
                        className={`wt-diet-chip ${menuDietFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setMenuDietFilter('all')}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        className={`wt-diet-chip is-veg ${menuDietFilter === 'veg' ? 'active' : ''}`}
                        onClick={() => setMenuDietFilter(f => (f === 'veg' ? 'all' : 'veg'))}
                      >
                        <span className="wt-diet-chip-dot is-veg" />
                        Veg
                      </button>
                      <button
                        type="button"
                        className={`wt-diet-chip is-nonveg ${menuDietFilter === 'nonveg' ? 'active' : ''}`}
                        onClick={() => setMenuDietFilter(f => (f === 'nonveg' ? 'all' : 'nonveg'))}
                      >
                        <span className="wt-diet-chip-dot is-nonveg" />
                        Non-Veg
                      </button>
                    </div>
                    {(menuCatFilter !== 'all' || menuSearch.trim() || menuDietFilter !== 'all') && (
                      <button
                        type="button"
                        className="wt-menu-reset-btn"
                        onClick={() => {
                          setMenuDietFilter('all');
                          selectMenuCategory('all');
                        }}
                      >
                        Reset
                      </button>
                    )}
                  </div>

                  {menuItems.length === 0 ? (
                    <div className="wt-menu-empty">
                      No active Dine-In dishes found. Sync menu in Admin → Dine-In → Menu first.
                    </div>
                  ) : menuViewData.totalCount === 0 ? (
                    <div className="wt-menu-empty">
                      No dishes match{menuSearch.trim() ? ` "${menuSearch.trim()}"` : ' this filter'}.
                    </div>
                  ) : menuViewData.mode === 'grouped' ? (
                    menuViewData.sections.map(sec => (
                      <div key={sec.id} className="wt-menu-cat-group">
                        <div className="wt-menu-cat-heading">
                          <span className="wt-menu-cat-heading-name">{sec.emoji} {sec.name}</span>
                          <span className="wt-menu-cat-heading-count">{sec.items.length}</span>
                        </div>
                        {sec.items.map(dish => renderMenuDishCard(dish, false))}
                      </div>
                    ))
                  ) : (
                    <>
                      <div className="wt-menu-cat-heading">
                        <span className="wt-menu-cat-heading-name">
                          {activeCategoryObj?.emoji ? `${activeCategoryObj.emoji} ` : ''}{activeCategoryLabel}
                        </span>
                        <span className="wt-menu-cat-heading-count">{menuViewData.primaryItems.length}</span>
                      </div>
                      {menuViewData.primaryItems.map(dish => renderMenuDishCard(dish, false))}
                      {menuViewData.otherItems.length > 0 && (
                        <div className="wt-menu-cat-group">
                          <div className="wt-menu-cat-heading is-other-matches">
                            <span className="wt-menu-cat-heading-name">Also in Other Categories</span>
                            <span className="wt-menu-cat-heading-count">{menuViewData.otherItems.length}</span>
                          </div>
                          {menuViewData.otherItems.map(dish => renderMenuDishCard(dish, true))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {cartOpen && (
              <div className="wt-cart-drawer">
                <div className="wt-sheet-box is-cart">
                  <div className="wt-cart-drawer-head">
                    <div className="wt-box-label is-amber">NEW KOT CART ({cartSummary.totalQty} ITEMS)</div>
                    <button type="button" className="wt-cart-clear-btn" onClick={() => setCart([])}>Clear All</button>
                  </div>
                  {cart.map((c, idx) => (
                    <div key={c.key + idx} className="wt-cart-line">
                      <div className="wt-cart-line-top">
                        <span className="wt-cart-line-name">{c.itemName} ({formatRs(c.unitPrice)})</span>
                        <div className="wt-cart-stepper">
                          <button type="button" className="wt-step-btn" onClick={() => setCart(prev => prev.map((x, i) => i === idx ? { ...x, qty: x.qty - 1 } : x).filter(x => x.qty > 0))}>
                            <Minus size={12} />
                          </button>
                          <strong>{c.qty}</strong>
                          <button type="button" className="wt-step-btn" onClick={() => setCart(prev => prev.map((x, i) => i === idx ? { ...x, qty: Math.min(99, x.qty + 1) } : x))}>
                            <Plus size={12} />
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        placeholder="Note (e.g. Less spicy, Extra gravy)"
                        value={c.notes}
                        maxLength={140}
                        onChange={(e) => setCart(prev => prev.map((x, i) => i === idx ? { ...x, notes: e.target.value } : x))}
                        className="wt-note-input"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="wt-sheet-footer">
              {cart.length > 0 && (
                <button
                  type="button"
                  className="wt-cart-summary-bar"
                  onClick={() => setIsCartExpanded(v => !v)}
                  aria-expanded={cartOpen}
                >
                  <span className="wt-cart-summary-left">
                    <ShoppingBag size={14} />
                    <span>{cartSummary.totalQty} {cartSummary.totalQty === 1 ? 'item' : 'items'} • {formatRs(cartSummary.totalAmount)}</span>
                  </span>
                  <span className="wt-cart-summary-right">
                    <span>{cartOpen ? 'Hide Notes' : 'Cart & Notes'}</span>
                    {cartOpen ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
                  </span>
                </button>
              )}
              <button type="button" className="wt-btn-primary" disabled={cart.length === 0 || isFiring} onClick={handleFireWaiterKot}>
                {isFiring
                  ? 'Sending to Kitchen...'
                  : cart.length > 0
                    ? `Fire to Kitchen (Round ${selectedSession ? (selectedSession.current_round || 1) + 1 : 1}) • ${formatRs(cartSummary.totalAmount)}`
                    : `Select dishes to fire • Round ${selectedSession ? (selectedSession.current_round || 1) + 1 : 1}`}
              </button>
            </div>
          </div>
        </div>
      )}
      {cancelModalItem && (
        <div
          className="wt-cancel-modal-backdrop"
          data-scroll-lock-overlay="open"
          role="dialog"
          aria-modal="true"
          aria-labelledby="wt-cancel-dish-title"
          onClick={(e) => { if (e.target === e.currentTarget && !isCancellingItem) setCancelModalItem(null); }}
        >
          <div className="wt-cancel-modal-card">
            <div className="wt-cancel-modal-head">
              <div>
                <h3 id="wt-cancel-dish-title" className="wt-cancel-modal-title">
                  Cancel {cancelModalItem.item_name}
                </h3>
                <div className="wt-cancel-modal-sub">
                  Ordered Qty: {cancelModalItem.qty} • Round {cancelModalItem.round_number || 1}
                </div>
              </div>
              <button type="button" className="wt-close-circle" onClick={() => !isCancellingItem && setCancelModalItem(null)}>✕</button>
            </div>

            {cancelModalItem.item_status === 'preparing' && (
              <div className="wt-cancel-prep-warn">
                ⚠️ Kitchen is already cooking this — alert will buzz kitchen immediately.
              </div>
            )}

            {Number(cancelModalItem.qty) > 1 && (
              <div className="wt-cancel-qty-box">
                <span className="wt-cancel-qty-label">
                  Cancel {cancelQty} of {cancelModalItem.qty}
                </span>
                <div className="wt-cart-stepper">
                  <button type="button" className="wt-step-btn" onClick={() => setCancelQty(q => Math.max(1, q - 1))}>
                    <Minus size={12} />
                  </button>
                  <strong style={{ minWidth: 20, textAlign: 'center' }}>{cancelQty}</strong>
                  <button type="button" className="wt-step-btn" onClick={() => setCancelQty(q => Math.min(Number(cancelModalItem.qty) || 1, q + 1))}>
                    <Plus size={12} />
                  </button>
                  <button type="button" className="wt-pill" onClick={() => setCancelQty(Number(cancelModalItem.qty) || 1)}>
                    Cancel All {cancelModalItem.qty}
                  </button>
                </div>
              </div>
            )}

            <div>
              <div className="wt-box-label">REASON</div>
              <div className="wt-cancel-reasons">
                {['Customer Changed Mind', 'Wrong Entry', 'Taking Too Long'].map(chip => (
                  <button
                    key={chip}
                    type="button"
                    className={`wt-pill ${cancelReasonChip === chip ? 'active' : ''}`}
                    onClick={() => setCancelReasonChip(chip)}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>

            <input
              type="text"
              value={cancelCustomNote}
              onChange={(e) => setCancelCustomNote(e.target.value)}
              placeholder="Optional short note for kitchen..."
              maxLength={80}
              className="wt-note-input is-modal"
            />

            <button type="button" className="wt-btn-cancel-confirm" disabled={isCancellingItem} onClick={handleConfirmWaiterCancel}>
              {isCancellingItem ? 'Cancelling...' : 'Confirm Cancel Dish'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
