import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Volume2, VolumeX, RefreshCw, Lock, Flame, Package, Utensils, Clock, CheckCircle2, Search, RotateCcw, BellRing, Sun, Moon, Layers, ClipboardList, X, AlertTriangle, Boxes, PackageCheck, PackageX } from 'lucide-react';
import { supabase } from '../../supabaseClient.js';
import { requestWakeLock, releaseWakeLock } from '../../wakeLockService.js';
import { unlockPortalAudio, playKitchenTicketChime, playKitchenCancelAlarm } from '../utils/kitchenAudio.js';
import {
  triggerNativeAlarm,
  acknowledgeNativeAlert,
  stopNativeAlarm,
  updateNativeOngoingStatus,
  setNativeShiftState,
  subscribeNativeAlarmStopped
} from '../lib/nativeBridge.ts';
import {
  DINE_IN_STATIONS,
  normalizeKotStation,
  inferKotStationFromDish,
  partitionKdsSessionItems,
  formatCancelledItemAttribution,
  computeBatchCookingSummary,
  applyRealtimeRowDelta,
  buildKitchenStockGroups,
  applyKitchenStockPatchToList
} from '../../api/_dineIn.js';
import {
  round2,
  normalizeInventoryCategory,
  sanitizeInventoryImageUrl,
  mergeInventoryCategoryList,
  normalizeTrackingMode,
  formatInventoryStock,
  getInventoryStepIncrement,
  computeInventoryStepDelta,
  getInventoryProgressMeta,
  sanitizeKitchenInventoryItem
} from '../../api/_inventory.js';
import './kitchenIn.css';

function readAdminSessionToken() {
  try {
    const raw = (typeof sessionStorage !== 'undefined' && (sessionStorage.getItem('quickbite_admin_token') || sessionStorage.getItem('quickbite_owner_token'))) || '';
    if (!raw || !raw.includes('.')) return '';
    const part = raw.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    const padded = part + '='.repeat((4 - (part.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    if (['admin', 'owner'].includes(payload.role) && payload.exp && payload.exp - Date.now() > 60000) {
      return raw;
    }
  } catch {}
  return '';
}

function getTimerBand(tsInput, nowMs) {
  const ts = typeof tsInput === 'number' ? tsInput : new Date(tsInput || Date.now()).getTime();
  const mins = Math.max(0, Math.floor((nowMs - (Number.isFinite(ts) ? ts : nowMs)) / 60000));
  const cls = mins >= 20 ? 'is-hot' : (mins >= 10 ? 'is-warm' : 'is-fresh');
  return { mins, cls, label: `${mins}m` };
}

function getShortCustomerName(name) {
  const clean = String(name || 'Online Guest').trim();
  const parts = clean.split(/\s+/).slice(0, 2);
  return parts.join(' ') || 'Online Guest';
}

function readStoredKdsTheme() {
  try {
    const val = typeof localStorage !== 'undefined' ? localStorage.getItem('smm_kds_theme') : '';
    return val === 'olive-dark' ? 'olive-dark' : 'light';
  } catch {
    return 'light';
  }
}

function KdsDishThumb({ imageUrl, alt }) {
  const [imgFailed, setImgFailed] = useState(false);
  const src = String(imageUrl || '').trim();
  if (!src || imgFailed) {
    return (
      <div className="kds-stock-thumb is-fallback" aria-hidden="true">
        <Utensils size={20} />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      className="kds-stock-thumb"
      loading="lazy"
      onError={() => setImgFailed(true)}
    />
  );
}

function getInventoryStatusRank(status) {
  if (status === 'out_of_stock') return 0;
  if (status === 'low') return 1;
  return 2;
}

function applyChefStepOptimistic(item, weightDelta, qtyDelta) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const curW = Math.max(0, Number(item?.weight_value) || 0);
  const curQ = Math.max(0, Number(item?.qty_value) || 0);
  const nextW = mode === 'quantity' ? 0 : round2(Math.max(0, curW + (Number(weightDelta) || 0)));
  const nextQ = mode === 'weight' ? 0 : round2(Math.max(0, curQ + (Number(qtyDelta) || 0)));

  const isDepleted = (mode === 'weight' && nextW <= 0)
    || (mode === 'quantity' && nextQ <= 0)
    || (mode === 'both' && nextW <= 0 && nextQ <= 0);

  let nextStatus = item?.stock_status || 'in_stock';
  if (isDepleted) {
    nextStatus = 'out_of_stock';
  } else if (nextStatus === 'out_of_stock') {
    nextStatus = 'in_stock';
  }

  return {
    ...item,
    weight_value: nextW,
    qty_value: nextQ,
    stock_status: nextStatus,
    chef_alert_active: nextStatus === 'out_of_stock' || nextStatus === 'low'
  };
}

export default function KitchenInApp({ initialParcelOrders = [] } = {}) {
  const [authToken, setAuthToken] = useState(() => readAdminSessionToken());
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [tables, setTables] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [kotBatches, setKotBatches] = useState([]);
  const [kotItems, setKotItems] = useState([]);
  const [deliveryOrders, setDeliveryOrders] = useState([]);
  const [parcelOrders, setParcelOrders] = useState(() => (Array.isArray(initialParcelOrders) ? initialParcelOrders : []));

  const [channelFilter, setChannelFilter] = useState('all'); // 'all' | 'delivery' | 'dine-in' | 'parcel'
  const [stationFilter, setStationFilter] = useState('all');
  const [viewTab, setViewTab] = useState('active'); // 'active' | 'completed'
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [kdsTheme, setKdsTheme] = useState(() => readStoredKdsTheme()); // 'light' | 'olive-dark'
  const [wakeLocked, setWakeLocked] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [retriggerBySession, setRetriggerBySession] = useState({});
  const [deliveryPackChecks, setDeliveryPackChecks] = useState({});
  const [rejectModalParcel, setRejectModalParcel] = useState(null);
  const [rejectSelectedItemKeys, setRejectSelectedItemKeys] = useState([]);
  const [rejectReasonChip, setRejectReasonChip] = useState('Item Out of Stock');
  const [rejectCustomNote, setRejectCustomNote] = useState('');
  const [rejectMarkUnavailable, setRejectMarkUnavailable] = useState(true);
  const [isSubmittingReject, setIsSubmittingReject] = useState(false);
  const [toastMsg, setToastMsg] = useState('');

  // Phase 3.5: Read-Only Menu Stock Control state (zero prices, quota-safe broadcast sync)
  const [stockDeliveryItems, setStockDeliveryItems] = useState([]);
  const [stockDineInItems, setStockDineInItems] = useState([]);
  const [stockParcelItems, setStockParcelItems] = useState([]);
  const [stockLoaded, setStockLoaded] = useState(false);
  const [stockSearch, setStockSearch] = useState('');
  const [stockStatusFilter, setStockStatusFilter] = useState('all'); // 'all' | 'in_stock' | 'out_of_stock'
  const [stockCategoryFilter, setStockCategoryFilter] = useState('all');
  const [stockChannelScope, setStockChannelScope] = useState('all'); // 'all' | 'delivery' | 'dine_in' | 'parcel'
  const [togglingStockKey, setTogglingStockKey] = useState('');
  const [confirmMarkAllOpen, setConfirmMarkAllOpen] = useState(false);
  const [isMarkingAllInStock, setIsMarkingAllInStock] = useState(false);
  const [stockOutModalState, setStockOutModalState] = useState(null);
  const [newOrderBannerInStock, setNewOrderBannerInStock] = useState(false);

  // Raw Inventory Stock state (Chef Read-Only View — ZERO prices, supplier names, or costs)
  const [stockScreenTab, setStockScreenTab] = useState('menu'); // 'menu' | 'inventory'
  const [inventoryItems, setInventoryItems] = useState([]);
  const [inventoryCategories, setInventoryCategories] = useState([]);
  const [inventoryLoaded, setInventoryLoaded] = useState(false);
  const [invSearch, setInvSearch] = useState('');
  const [invStatusFilter, setInvStatusFilter] = useState('all'); // 'all' | 'in_stock' | 'low' | 'out_of_stock'
  const [invCategoryFilter, setInvCategoryFilter] = useState('all');
  const [updatingInvItemId, setUpdatingInvItemId] = useState('');
  const [linkedDishCascadeModal, setLinkedDishCascadeModal] = useState(null);
  const [isSubmittingCascade, setIsSubmittingCascade] = useState(false);

  const seenRoundBySessionRef = useRef(new Map());
  const seenDeliveryIdsRef = useRef(new Set());
  const seenParcelIdsRef = useRef(new Set());
  const seenUnackCancelIdsRef = useRef(new Set());
  const soundEnabledRef = useRef(true);
  const viewTabRef = useRef(viewTab);
  const broadcastRef = useRef(null);
  const kitchenStockChannelRef = useRef(null);
  const pendingInvStepRef = useRef(new Map());
  const inFlightInvStepIdsRef = useRef(new Set());
  const activeSessionAlertIdsRef = useRef(new Map());
  const prevInvStatusByIdRef = useRef(new Map());
  const sessionsRef = useRef([]);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  const notifyNewDineInKot = useCallback((sesId, round, explicitTableLabel = '') => {
    const key = String(sesId || '').trim();
    if (!key) return;
    const alertId = `dinein-${key}-r${round}`;
    const existing = activeSessionAlertIdsRef.current.get(key) || new Set();
    existing.add(alertId);
    activeSessionAlertIdsRef.current.set(key, existing);
    const sesMatch = sessionsRef.current.find(s => String(s.id) === key);
    const tableLabel = explicitTableLabel || sesMatch?.table_label || 'Table';
    triggerNativeAlarm({
      alertId,
      title: `New Dine-In KOT • Table ${tableLabel}`,
      body: `Round ${round} ticket fired in Kitchen Inside`,
      type: 'new_ticket',
      loopSound: Boolean(soundEnabledRef.current)
    });
  }, []);

  const flushPendingInvSteps = useCallback(({ useKeepalive = false } = {}) => {
    const stepMap = pendingInvStepRef.current;
    if (stepMap.size === 0) return;
    const tok = authToken || readAdminSessionToken();
    const entries = Array.from(stepMap.entries());
    for (const [idKey, snap] of entries) {
      if (snap?.timerId) clearTimeout(snap.timerId);
      stepMap.delete(idKey);
      if (!snap || !snap.baselineItem || !tok) continue;
      const finalOpt = applyChefStepOptimistic(snap.baselineItem, snap.weightDelta, snap.qtyDelta);
      const actualW = round2((Number(finalOpt.weight_value) || 0) - (Number(snap.baselineItem.weight_value) || 0));
      const actualQ = round2((Number(finalOpt.qty_value) || 0) - (Number(snap.baselineItem.qty_value) || 0));
      if (actualW === 0 && actualQ === 0) continue;

      if (useKeepalive) {
        if (typeof fetch === 'function') {
          fetch('/api/inventory', {
            method: 'POST',
            keepalive: true,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${tok}`,
              'x-admin-token': tok
            },
            body: JSON.stringify({
              action: 'chef_adjust_quantity',
              itemId: snap.baselineItem.id,
              weightDelta: actualW,
              qtyDelta: actualQ
            })
          }).catch(() => {});
        }
        continue;
      }

      inFlightInvStepIdsRef.current.add(idKey);
      fetch('/api/inventory', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tok}`,
          'x-admin-token': tok
        },
        body: JSON.stringify({
          action: 'chef_adjust_quantity',
          itemId: snap.baselineItem.id,
          weightDelta: actualW,
          qtyDelta: actualQ
        })
      })
        .then(r => r.json().catch(() => ({})))
        .then((res) => {
          inFlightInvStepIdsRef.current.delete(idKey);
          const serverSafe = res?.item ? sanitizeKitchenInventoryItem(res.item) : null;
          if (serverSafe) {
            setInventoryItems(prev => prev.map(it => (String(it.id) === idKey ? serverSafe : it)));
          }
        })
        .catch(() => {
          inFlightInvStepIdsRef.current.delete(idKey);
        });
    }
  }, [authToken]);

  useEffect(() => {
    const onPageHide = () => flushPendingInvSteps({ useKeepalive: true });
    const onVisChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        flushPendingInvSteps({ useKeepalive: true });
      }
    };
    if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisChange);
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisChange);
      flushPendingInvSteps({ useKeepalive: true });
    };
  }, [flushPendingInvSteps]);

  useEffect(() => {
    return subscribeNativeAlarmStopped(() => {
      // Native alarm silenced by staff; stop any overlapping web audio chime cleanly
    });
  }, []);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    viewTabRef.current = viewTab;
    if (viewTab === 'active') setNewOrderBannerInStock(false);
    if (viewTab !== 'menu-stock') {
      flushPendingInvSteps({ useKeepalive: false });
    }
  }, [viewTab, flushPendingInvSteps]);

  useEffect(() => {
    if (stockScreenTab !== 'inventory') {
      flushPendingInvSteps({ useKeepalive: false });
    }
  }, [stockScreenTab, flushPendingInvSteps]);

  useEffect(() => {
    try {
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.kdsTheme = kdsTheme;
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', kdsTheme === 'olive-dark' ? '#131110' : '#F5F0E7');
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('smm_kds_theme', kdsTheme);
      }
    } catch {}
  }, [kdsTheme]);

  const showToast = useCallback((msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(prev => (prev === msg ? '' : prev)), 2800);
  }, []);

  const callDineInApi = useCallback(async (action, payload = {}, tok = authToken) => {
    const res = await fetch('/api/dine-in', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(tok ? { Authorization: `Bearer ${tok}`, 'x-admin-token': tok } : {})
      },
      body: JSON.stringify({ action, ...payload })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) setAuthToken('');
      throw new Error(data?.error || `Request failed (${res.status})`);
    }
    return data;
  }, [authToken]);

  const callParcelApi = useCallback(async (action, payload = {}, tok = authToken) => {
    const res = await fetch('/api/parcel', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(tok ? { Authorization: `Bearer ${tok}`, 'x-admin-token': tok } : {})
      },
      body: JSON.stringify({ action, ...payload })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) setAuthToken('');
      throw new Error(data?.error || `Request failed (${res.status})`);
    }
    return data;
  }, [authToken]);

  const callInventoryApi = useCallback(async (action, payload = {}, tok = authToken) => {
    const res = await fetch('/api/inventory', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(tok ? { Authorization: `Bearer ${tok}`, 'x-admin-token': tok } : {})
      },
      body: JSON.stringify({ action, ...payload })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) setAuthToken('');
      throw new Error(data?.error || `Request failed (${res.status})`);
    }
    return data;
  }, [authToken]);

  const applyStockPatch = useCallback((payload) => {
    if (!payload || typeof payload !== 'object') return;
    const avail = payload.is_available !== false;
    const itemName = String(payload.item_name || '').trim();
    const stockOutMode = avail ? null : (payload.stock_out_mode || 'manual');
    const stockOutDate = avail ? null : (payload.stock_out_date || null);
    const delIds = Array.isArray(payload.updated_delivery_ids) ? payload.updated_delivery_ids : [];
    const diIds = Array.isArray(payload.updated_dine_in_ids) ? payload.updated_dine_in_ids : [];
    const prcIds = Array.isArray(payload.updated_parcel_ids) ? payload.updated_parcel_ids : [];
    if (delIds.length > 0) {
      setStockDeliveryItems(prev => applyKitchenStockPatchToList(prev, { ids: delIds, itemName, isAvailable: avail, availField: 'is_available', stockOutMode, stockOutDate }));
    }
    if (diIds.length > 0) {
      setStockDineInItems(prev => applyKitchenStockPatchToList(prev, { ids: diIds, itemName, isAvailable: avail, availField: 'is_available', stockOutMode, stockOutDate }));
    }
    if (prcIds.length > 0) {
      setStockParcelItems(prev => applyKitchenStockPatchToList(prev, { ids: prcIds, itemName, isAvailable: avail, availField: 'is_available', stockOutMode, stockOutDate }));
    }
  }, []);

  const loadKdsBootstrap = useCallback(async (tok = authToken) => {
    if (!tok) return;
    try {
      const [data, stockData, invData] = await Promise.all([
        callDineInApi('kitchen_in_bootstrap', {}, tok),
        callDineInApi('kitchen_stock_bootstrap', {}, tok).catch(() => null),
        callInventoryApi('kitchen_inventory_bootstrap', {}, tok).catch(() => null)
      ]);
      const nextSessions = Array.isArray(data.sessions) ? data.sessions : [];
      const nextDelivery = Array.isArray(data.deliveryOrders) ? data.deliveryOrders : [];
      const nextParcel = Array.isArray(data.parcelOrders) ? data.parcelOrders : [];
      setTables(Array.isArray(data.tables) ? data.tables : []);
      setSessions(nextSessions);
      setKotBatches(Array.isArray(data.kotBatches) ? data.kotBatches : []);
      setKotItems(Array.isArray(data.kotItems) ? data.kotItems : []);
      setDeliveryOrders(nextDelivery);
      if (Array.isArray(data.parcelOrders)) setParcelOrders(nextParcel);

      if (stockData && stockData.success) {
        setStockDeliveryItems(Array.isArray(stockData.deliveryItems) ? stockData.deliveryItems : []);
        setStockDineInItems(Array.isArray(stockData.dineInItems) ? stockData.dineInItems : []);
        setStockParcelItems(Array.isArray(stockData.parcelItems) ? stockData.parcelItems : []);
        setStockLoaded(true);
      }

      if (invData && invData.success) {
        const sanitizedInv = (Array.isArray(invData.items) ? invData.items : []).map(sanitizeKitchenInventoryItem).filter(Boolean);
        setInventoryItems(sanitizedInv);
        if (Array.isArray(invData.categories)) {
          setInventoryCategories(invData.categories);
        }
        for (const invItem of sanitizedInv) {
          prevInvStatusByIdRef.current.set(String(invItem.id), invItem.stock_status);
        }
        setInventoryLoaded(true);
      }

      for (const s of nextSessions) {
        const curSeen = seenRoundBySessionRef.current.get(String(s.id)) || 0;
        const rNum = Number(s.current_round || 1);
        if (rNum > curSeen) seenRoundBySessionRef.current.set(String(s.id), rNum);
      }
      for (const it of Array.isArray(data.kotItems) ? data.kotItems : []) {
        if (it && it.item_status === 'cancelled' && !it.cancel_acknowledged_at) {
          seenUnackCancelIdsRef.current.add(String(it.id));
        }
      }
      for (const ord of nextDelivery) {
        seenDeliveryIdsRef.current.add(String(ord.id));
      }
      for (const prc of nextParcel) {
        seenParcelIdsRef.current.add(String(prc.id));
      }
    } catch (err) {
      showToast(err.message);
    }
  }, [authToken, callDineInApi, callInventoryApi, showToast]);

  // Lightweight 30s clock refresh (ZERO database queries)
  useEffect(() => {
    let active = true;
    let timerId = null;
    const tick = () => {
      timerId = setTimeout(() => {
        if (!active) return;
        setNowMs(Date.now());
        tick();
      }, 30000);
    };
    tick();
    return () => {
      active = false;
      if (timerId) clearTimeout(timerId);
    };
  }, []);

  // Realtime Channels (Dine-In postgres_changes + Delivery kitchen-broadcast)
  useEffect(() => {
    if (!authToken) return undefined;
    loadKdsBootstrap(authToken);

    if (!supabase) return undefined;

    const diChannel = supabase
      .channel('smm-kitchen-in-dinein')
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
        if (next && next.id) {
          const prevKnown = seenRoundBySessionRef.current.get(String(next.id)) || 0;
          const nextRound = Number(next.current_round || 1);
          if (nextRound > prevKnown) {
            seenRoundBySessionRef.current.set(String(next.id), nextRound);
            if (prevKnown > 0 || payload.eventType === 'INSERT') {
              if (soundEnabledRef.current) playKitchenTicketChime();
              notifyNewDineInKot(next.id, nextRound, next.table_label || '');
              if (viewTabRef.current === 'menu-stock') setNewOrderBannerInStock(true);
              if (nextRound > 1) {
                setRetriggerBySession(prev => ({ ...prev, [next.id]: nextRound }));
              }
            }
          }
        }
        setSessions(prev => applyRealtimeRowDelta(prev, payload, 'id'));
        setNowMs(Date.now());
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dine_in_kot_batches' }, (payload) => {
        if (payload?.eventType === 'INSERT' && payload.new) {
          const sesId = String(payload.new.session_id || '');
          const round = Number(payload.new.round_number || 1);
          const prevKnown = seenRoundBySessionRef.current.get(sesId) || 0;
          if (round > prevKnown) {
            seenRoundBySessionRef.current.set(sesId, round);
            if (soundEnabledRef.current) playKitchenTicketChime();
            notifyNewDineInKot(sesId, round);
            if (viewTabRef.current === 'menu-stock') setNewOrderBannerInStock(true);
            if (round > 1) {
              setRetriggerBySession(prev => ({ ...prev, [sesId]: round }));
            }
          }
        }
        setKotBatches(prev => applyRealtimeRowDelta(prev, payload, 'id'));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dine_in_kot_items' }, (payload) => {
        const nextItem = payload?.new;
        if (nextItem && nextItem.item_status === 'cancelled' && nextItem.cancel_acknowledged_at && nextItem.id) {
          acknowledgeNativeAlert(`cancel-${nextItem.id}`);
        } else if (nextItem && nextItem.item_status === 'cancelled' && !nextItem.cancel_acknowledged_at) {
          const cid = String(nextItem.id || '');
          if (cid && !seenUnackCancelIdsRef.current.has(cid)) {
            seenUnackCancelIdsRef.current.add(cid);
            if (soundEnabledRef.current) playKitchenCancelAlarm();
            triggerNativeAlarm({
              alertId: `cancel-${cid}`,
              title: 'ITEM CANCELLED',
              body: `${nextItem.qty || 1}x ${nextItem.item_name} — Stop cooking & tap Got It`,
              type: 'cancel',
              loopSound: Boolean(soundEnabledRef.current)
            });
            if (viewTabRef.current === 'menu-stock') setNewOrderBannerInStock(true);
          }
        } else if (payload?.eventType === 'INSERT' && nextItem) {
          const sesId = String(nextItem.session_id || '');
          const round = Number(nextItem.round_number || 1);
          const prevKnown = seenRoundBySessionRef.current.get(sesId) || 0;
          if (round > prevKnown) {
            seenRoundBySessionRef.current.set(sesId, round);
            if (soundEnabledRef.current) playKitchenTicketChime();
            notifyNewDineInKot(sesId, round);
            if (viewTabRef.current === 'menu-stock') setNewOrderBannerInStock(true);
            if (round > 1) {
              setRetriggerBySession(prev => ({ ...prev, [sesId]: round }));
            }
          }
        }
        setKotItems(prev => applyRealtimeRowDelta(prev, payload, 'id'));
        setNowMs(Date.now());
      })
      .subscribe();

    const deliveryBroadcast = supabase
      .channel('quickbite-kitchen-broadcast', { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'new_order' }, (evt) => {
        const order = evt?.payload?.order;
        if (order && ['accepted', 'cooking'].includes(order.status)) {
          if (!seenDeliveryIdsRef.current.has(String(order.id))) {
            seenDeliveryIdsRef.current.add(String(order.id));
            if (soundEnabledRef.current) playKitchenTicketChime();
            triggerNativeAlarm({
              alertId: `delivery-${order.id}`,
              title: `New Delivery Ticket #${String(order.id).replace(/^#/, '').slice(-6)}`,
              body: `${getShortCustomerName(order.customer_name)} • Ready to pack`,
              type: 'new_ticket',
              loopSound: Boolean(soundEnabledRef.current)
            });
            if (viewTabRef.current === 'menu-stock') setNewOrderBannerInStock(true);
          }
          setDeliveryOrders(prev => applyRealtimeRowDelta(prev, { eventType: 'UPSERT', new: order }, 'id'));
        } else {
          loadKdsBootstrap(authToken);
        }
      })
      .on('broadcast', { event: 'order_status_updated' }, (evt) => {
        const p = evt?.payload || {};
        if (!p.orderId) return;
        const targetId = String(p.orderId).replace(/^#/, '');
        if (p.status && p.status !== 'accepted') {
          acknowledgeNativeAlert(`delivery-${p.orderId}`);
          acknowledgeNativeAlert(`delivery-#${targetId}`);
        }
        if (p.status === 'accepted' || p.status === 'cooking') {
          setDeliveryOrders(prev => {
            const exists = prev.some(o => String(o.id).replace(/^#/, '') === targetId);
            if (!exists) {
              loadKdsBootstrap(authToken);
              return prev;
            }
            return prev.map(o => (String(o.id).replace(/^#/, '') === targetId ? { ...o, status: p.status, status_label: p.statusLabel || o.status_label } : o));
          });
        } else {
          setDeliveryOrders(prev => prev.map(o => (
            String(o.id).replace(/^#/, '') === targetId
              ? { ...o, status: p.status, status_label: p.statusLabel || o.status_label }
              : o
          )));
        }
      })
      .subscribe();

    const parcelChannel = supabase
      .channel('smm-kitchen-in-parcel')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'parcel_orders' }, (payload) => {
        const evt = String(payload?.eventType || '').toUpperCase();
        const next = payload?.new;
        const old = payload?.old;
        if (evt === 'DELETE' && old?.id) {
          setParcelOrders(prev => prev.filter(p => String(p.id) !== String(old.id)));
          return;
        }
        if (next && next.id) {
          if (next.status && next.status !== 'pending') {
            acknowledgeNativeAlert(`parcel-${next.id}`);
          }
          if (['rejected', 'cancelled', 'collected'].includes(next.status)) {
            setParcelOrders(prev => prev.filter(p => String(p.id) !== String(next.id)));
            return;
          }
          if (evt === 'INSERT' && ['pending', 'preparing'].includes(next.status)) {
            if (!seenParcelIdsRef.current.has(String(next.id))) {
              seenParcelIdsRef.current.add(String(next.id));
              if (soundEnabledRef.current) playKitchenTicketChime();
              triggerNativeAlarm({
                alertId: `parcel-${next.id}`,
                title: `New Parcel Ticket #${next.order_code || next.token_number || next.id}`,
                body: 'Walk-in parcel order waiting in Kitchen Inside',
                type: 'new_ticket',
                loopSound: Boolean(soundEnabledRef.current)
              });
              if (viewTabRef.current === 'menu-stock') setNewOrderBannerInStock(true);
            }
          }
          setParcelOrders(prev => {
            const idx = prev.findIndex(p => String(p.id) === String(next.id));
            if (idx >= 0) {
              const updated = [...prev];
              updated[idx] = { ...prev[idx], ...next, token: next.order_code || prev[idx].token };
              return updated;
            }
            // Pull items once if an order arrives before item events
            loadKdsBootstrap(authToken);
            return [...prev, { ...next, token: next.order_code || `PRC-${next.token_number || ''}`, items: [] }];
          });
          setNowMs(Date.now());
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'parcel_order_items' }, (payload) => {
        const next = payload?.new;
        const orderId = String(next?.parcel_order_id || payload?.old?.parcel_order_id || '');
        if (!orderId) return;
        setParcelOrders(prev => prev.map(p => {
          if (String(p.id) !== orderId) return p;
          const nextItems = applyRealtimeRowDelta(p.items || [], payload, 'id').filter(i => i.item_status !== 'rejected');
          return { ...p, items: nextItems };
        }));
      })
      .subscribe();

    const kitchenStockChannel = supabase
      .channel('kitchen_stock_sync', { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'stock_toggled' }, (evt) => {
        applyStockPatch(evt?.payload);
      })
      .subscribe();

    const inventoryChannel = supabase
      .channel('smm-kitchen-in-inventory')
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'inventory_items',
        select: [
          'id', 'name', 'category', 'image_url', 'tracking_mode',
          'weight_value', 'weight_unit', 'full_weight_capacity',
          'qty_value', 'qty_unit', 'full_qty_capacity',
          'unit_weight_ratio', 'stock_status', 'linked_dish_names',
          'chef_alert_active', 'is_active', 'updated_at'
        ]
      }, (payload) => {
        const evt = String(payload?.eventType || '').toUpperCase();
        if (evt === 'DELETE') {
          setInventoryItems(prev => applyRealtimeRowDelta(prev, payload, 'id'));
          return;
        }
        if (payload?.new?.is_active === false) {
          setInventoryItems(prev => prev.filter(it => String(it.id) !== String(payload.new.id)));
          return;
        }
        const safeNext = sanitizeKitchenInventoryItem(payload?.new);
        if (!safeNext || !safeNext.id) return;
        const nextIdKey = String(safeNext.id);
        const prevInvStatus = prevInvStatusByIdRef.current.get(nextIdKey);
        prevInvStatusByIdRef.current.set(nextIdKey, safeNext.stock_status);
        if (
          (safeNext.stock_status === 'out_of_stock' || safeNext.stock_status === 'low') &&
          prevInvStatus !== safeNext.stock_status
        ) {
          triggerNativeAlarm({
            alertId: `inv-${nextIdKey}-${safeNext.stock_status}`,
            title: safeNext.stock_status === 'out_of_stock' ? 'Inventory Out of Stock' : 'Inventory Running Low',
            body: safeNext.name,
            type: 'inventory_alert',
            loopSound: false
          });
        }
        if (pendingInvStepRef.current.has(nextIdKey) || inFlightInvStepIdsRef.current.has(nextIdKey)) {
          const pend = pendingInvStepRef.current.get(nextIdKey);
          if (pend) {
            pend.baselineItem = safeNext;
            const merged = applyChefStepOptimistic(safeNext, pend.weightDelta, pend.qtyDelta);
            setInventoryItems(prev => applyRealtimeRowDelta(prev, { eventType: evt, new: merged }, 'id'));
          }
          return;
        }
        setInventoryItems(prev => applyRealtimeRowDelta(prev, { eventType: evt, new: safeNext }, 'id'));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_categories' }, (payload) => {
        setInventoryCategories(prev => applyRealtimeRowDelta(prev, payload, 'id'));
      })
      .subscribe();

    broadcastRef.current = deliveryBroadcast;
    kitchenStockChannelRef.current = kitchenStockChannel;

    return () => {
      try { supabase.removeChannel(diChannel); } catch {}
      try { supabase.removeChannel(deliveryBroadcast); } catch {}
      try { supabase.removeChannel(parcelChannel); } catch {}
      try { supabase.removeChannel(kitchenStockChannel); } catch {}
      try { supabase.removeChannel(inventoryChannel); } catch {}
      broadcastRef.current = null;
      kitchenStockChannelRef.current = null;
    };
  }, [authToken, loadKdsBootstrap, applyStockPatch]);

  const handleKdsPinLogin = async (e) => {
    e.preventDefault();
    const clean = pinInput.trim();
    if (!clean || isLoggingIn) return;
    setIsLoggingIn(true);
    setPinError('');
    await unlockPortalAudio();
    const ok = await requestWakeLock();
    setWakeLocked(ok);

    try {
      const res = await fetch('/api/admin-auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: clean })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.token || !['admin', 'owner'].includes(data.role)) {
        throw new Error(data?.error || 'Invalid Kitchen / Admin PIN');
      }
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(data.role === 'owner' ? 'quickbite_owner_token' : 'quickbite_admin_token', data.token);
      }
      setAuthToken(data.token);
      setPinInput('');
    } catch (err) {
      setPinError(err.message);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleKotItemStatus = useCallback(async (itemId, newStatus, sessionId = null) => {
    const nowIso = new Date().toISOString();
    setKotItems(prev => prev.map(it => (
      String(it.id) === String(itemId)
        ? {
            ...it,
            item_status: newStatus,
            ...(newStatus === 'preparing' ? { preparing_at: it.preparing_at || nowIso } : {}),
            ...(newStatus === 'ready' ? { ready_at: it.ready_at || nowIso } : {})
          }
        : it
    )));
    if (sessionId) {
      const tracked = activeSessionAlertIdsRef.current.get(String(sessionId));
      if (tracked) {
        tracked.forEach(aid => acknowledgeNativeAlert(aid));
        activeSessionAlertIdsRef.current.delete(String(sessionId));
      }
      setRetriggerBySession(prev => {
        if (!prev[sessionId]) return prev;
        const copy = { ...prev };
        delete copy[sessionId];
        return copy;
      });
    }
    try {
      await callDineInApi('update_kot_item_status', { itemId, newStatus });
    } catch (err) {
      showToast(err.message);
      loadKdsBootstrap();
    }
  }, [callDineInApi, loadKdsBootstrap, showToast]);

  const handleAckCancelledItem = useCallback(async (itemId) => {
    const nowIso = new Date().toISOString();
    acknowledgeNativeAlert(`cancel-${itemId}`);
    setKotItems(prev => prev.map(it => (
      String(it.id) === String(itemId)
        ? { ...it, cancel_acknowledged_at: nowIso }
        : it
    )));
    try {
      await callDineInApi('acknowledge_cancelled_kot_item', { itemId });
      showToast('✓ Cancel alarm cleared');
    } catch (err) {
      showToast(err.message);
      loadKdsBootstrap();
    }
  }, [callDineInApi, loadKdsBootstrap, showToast]);

  const handleAdvanceDeliveryOrder = useCallback(async (order, nextStatus) => {
    acknowledgeNativeAlert(`delivery-${order.id}`);
    const statusLabel = nextStatus === 'ready_for_pickup' ? 'Ready to Dispatch' : 'Preparing';
    const stepIndex = nextStatus === 'ready_for_pickup' ? 2 : 1;
    setDeliveryOrders(prev => prev.map(o => (
      String(o.id) === String(order.id) ? { ...o, status: nextStatus, status_label: statusLabel } : o
    )));

    try {
      const res = await fetch('/api/order-action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'x-admin-token': authToken
        },
        body: JSON.stringify({
          action: 'update_status',
          orderId: order.id,
          status: nextStatus,
          statusLabel,
          stepIndex
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Could not update delivery order status');

      if (broadcastRef.current && broadcastRef.current.state === 'joined') {
        broadcastRef.current.send({
          type: 'broadcast',
          event: 'order_status_updated',
          payload: {
            orderId: order.id,
            status: nextStatus,
            statusLabel,
            stepIndex,
            timestamp: Date.now()
          }
        }).catch(() => {});
      }
      showToast(`DELIVERY #${String(order.id).slice(-6)} → ${statusLabel}`);
    } catch (err) {
      showToast(err.message);
      loadKdsBootstrap();
    }
  }, [authToken, loadKdsBootstrap, showToast]);

  const handleParcelItemStatus = useCallback(async (parcelId, itemIdx, nextStatus) => {
    acknowledgeNativeAlert(`parcel-${parcelId}`);
    let targetItemId = null;
    setParcelOrders(prev => prev.map(parcel => {
      if (String(parcel.id) !== String(parcelId)) return parcel;
      const items = (parcel.items || []).map((it, idx) => {
        if (idx === itemIdx) {
          targetItemId = it.id || null;
          return { ...it, item_status: nextStatus };
        }
        return it;
      });
      return {
        ...parcel,
        status: nextStatus === 'preparing' && parcel.status === 'pending' ? 'preparing' : parcel.status,
        items
      };
    }));
    if (targetItemId) {
      try {
        await callParcelApi('update_parcel_item_status', { itemId: targetItemId, newStatus: nextStatus });
      } catch (err) {
        showToast(err.message);
        loadKdsBootstrap();
      }
    }
  }, [callParcelApi, loadKdsBootstrap, showToast]);

  const handleAdvanceParcelStatus = useCallback(async (parcel, nextStatus) => {
    acknowledgeNativeAlert(`parcel-${parcel.id}`);
    const label = nextStatus === 'ready' ? 'Ready for Pickup' : 'Preparing';
    setParcelOrders(prev => prev.map(p => (
      String(p.id) !== String(parcel.id)
        ? p
        : {
            ...p,
            status: nextStatus,
            items: (p.items || []).map(it => ({
              ...it,
              item_status: nextStatus === 'ready' ? 'ready' : (it.item_status === 'pending' ? 'preparing' : it.item_status)
            }))
          }
    )));
    try {
      await callParcelApi('update_parcel_status', { orderId: parcel.id, status: nextStatus });
      showToast(`PARCEL #${parcel.order_code || parcel.token || parcel.id} → ${label}`);
    } catch (err) {
      showToast(err.message);
      loadKdsBootstrap();
    }
  }, [callParcelApi, loadKdsBootstrap, showToast]);

  const openRejectParcelModal = useCallback((parcel) => {
    const items = Array.isArray(parcel?.items) ? parcel.items : [];
    setRejectModalParcel(parcel);
    setRejectSelectedItemKeys(items.length > 0 ? [String(items[0].id || 0)] : []);
    setRejectReasonChip('Item Out of Stock');
    setRejectCustomNote('');
    setRejectMarkUnavailable(true);
  }, []);

  const handleConfirmRejectParcel = useCallback(async () => {
    if (!rejectModalParcel || isSubmittingReject) return;
    acknowledgeNativeAlert(`parcel-${rejectModalParcel.id}`);
    setIsSubmittingReject(true);
    try {
      const items = Array.isArray(rejectModalParcel.items) ? rejectModalParcel.items : [];
      const selectedOos = items
        .filter((it, idx) => rejectSelectedItemKeys.includes(String(it.id || idx)))
        .map(it => ({ menu_item_id: it.menu_item_id || null, item_name: it.item_name || it.name }));
      const reason = rejectCustomNote.trim()
        ? `${rejectReasonChip}: ${rejectCustomNote.trim()}`
        : rejectReasonChip;

      await callParcelApi('reject_parcel_order', {
        orderId: rejectModalParcel.id,
        reason,
        outOfStockItems: selectedOos,
        markItemsUnavailable: rejectMarkUnavailable
      });

      const oosParcelIds = rejectMarkUnavailable
        ? selectedOos.map(x => x.menu_item_id).filter(Boolean).map(String)
        : [];
      if (oosParcelIds.length > 0) {
        const patchPayload = {
          item_name: selectedOos.map(x => x.item_name).filter(Boolean).join(', '),
          is_available: false,
          updated_delivery_ids: [],
          updated_dine_in_ids: [],
          updated_parcel_ids: oosParcelIds
        };
        applyStockPatch(patchPayload);
        if (kitchenStockChannelRef.current) {
          kitchenStockChannelRef.current.send({
            type: 'broadcast',
            event: 'stock_toggled',
            payload: patchPayload
          }).catch(() => {});
        }
      }

      setParcelOrders(prev => prev.filter(p => String(p.id) !== String(rejectModalParcel.id)));
      showToast(`Rejected PARCEL #${rejectModalParcel.order_code || rejectModalParcel.token || ''}`);
      setRejectModalParcel(null);
    } catch (err) {
      showToast(err.message);
    } finally {
      setIsSubmittingReject(false);
    }
  }, [applyStockPatch, callParcelApi, isSubmittingReject, rejectCustomNote, rejectMarkUnavailable, rejectModalParcel, rejectReasonChip, rejectSelectedItemKeys, showToast]);

  // Derived KDS Ticket Models (Single Box Per Dine-In Table Session + Delivery PACK + Parcel PACK)
  const { dineInCards, activeDeliveryOrders, completedDeliveryOrders, activeParcelOrders, completedParcelOrders } = useMemo(() => {
    const tblMap = new Map(tables.map(t => [String(t.id), t]));
    const cards = [];

    for (const ses of sessions) {
      if (!ses || !['open', 'billed'].includes(ses.status)) continue;
      const sesItems = kotItems.filter(it => String(it.session_id) === String(ses.id) && (!it.is_voided || it.item_status === 'cancelled'));
      const stationFilteredItems = stationFilter === 'all'
        ? sesItems
        : sesItems.filter(it => normalizeKotStation(it.kot_station) === stationFilter);
      if (stationFilteredItems.length === 0) continue;

      const sesBatches = kotBatches.filter(b => String(b.session_id) === String(ses.id));
      const { unackCancelledItems, ackCancelledItems, rounds } = partitionKdsSessionItems(stationFilteredItems, sesBatches);
      const hasUnackCancelled = unackCancelledItems.length > 0;
      const hasPendingOrPreparing = stationFilteredItems.some(it => !it.is_voided && ['pending', 'preparing'].includes(it.item_status));
      const tbl = tblMap.get(String(ses.table_id));
      const retriggerRound = retriggerBySession[ses.id] || 0;
      const latestCancelTs = unackCancelledItems.reduce((mx, c) => Math.max(mx, new Date(c.cancelled_at || 0).getTime()), 0);
      const sortTs = Math.max(
        new Date(ses.last_kot_at || ses.created_at || 0).getTime(),
        retriggerRound > 0 ? nowMs : 0,
        latestCancelTs
      );

      cards.push({
        kind: 'dine-in',
        id: ses.id,
        tableLabel: ses.table_label || tbl?.table_number || 'Table',
        waiterName: ses.waiter_name || '',
        createdAt: ses.last_kot_at || ses.created_at,
        retriggerRound,
        hasUnackCancelled,
        unackCancelledItems,
        ackCancelledItems,
        hasActiveItems: hasPendingOrPreparing || hasUnackCancelled,
        rounds,
        sortTs
      });
    }

    const filterDeliveryByStation = (ord) => {
      if (stationFilter === 'all') return true;
      const list = Array.isArray(ord.items) ? ord.items : [];
      return list.some(it => normalizeKotStation(it.kot_station || inferKotStationFromDish(it.name)) === stationFilter);
    };

    const filterParcelByStation = (prc) => {
      if (stationFilter === 'all') return true;
      const list = Array.isArray(prc.items) ? prc.items : [];
      return list.some(it => normalizeKotStation(it.kot_station || inferKotStationFromDish(it.item_name || it.name)) === stationFilter);
    };

    const actDel = deliveryOrders.filter(o => o && ['accepted', 'cooking'].includes(o.status) && filterDeliveryByStation(o));
    const compDel = deliveryOrders.filter(o => o && o.status === 'ready_for_pickup' && filterDeliveryByStation(o));
    const actParcel = parcelOrders.filter(p => p && ['pending', 'accepted', 'cooking', 'preparing'].includes(p.status) && filterParcelByStation(p));
    const compParcel = parcelOrders.filter(p => p && ['ready', 'ready_for_pickup', 'completed'].includes(p.status) && filterParcelByStation(p));

    return {
      dineInCards: cards,
      activeDeliveryOrders: actDel,
      completedDeliveryOrders: compDel,
      activeParcelOrders: actParcel,
      completedParcelOrders: compParcel
    };
  }, [kotBatches, kotItems, deliveryOrders, nowMs, parcelOrders, retriggerBySession, sessions, stationFilter, tables]);

  const activeDineInCards = dineInCards.filter(c => c.hasActiveItems).toSorted((a, b) => {
    if (Boolean(b.hasUnackCancelled) !== Boolean(a.hasUnackCancelled)) return b.hasUnackCancelled ? 1 : -1;
    if (Boolean(b.retriggerRound) !== Boolean(a.retriggerRound)) return b.retriggerRound ? 1 : -1;
    return b.sortTs - a.sortTs;
  });
  const completedDineInCards = dineInCards.filter(c => !c.hasActiveItems);

  const batchSummary = useMemo(() => computeBatchCookingSummary({
    dineInItems: kotItems,
    deliveryOrders,
    parcelOrders,
    stationFilter
  }), [deliveryOrders, kotItems, parcelOrders, stationFilter]);

  const stationActiveCounts = useMemo(() => {
    const counts = {};
    for (const st of DINE_IN_STATIONS) counts[st] = 0;

    for (const ses of sessions) {
      if (!ses || !['open', 'billed'].includes(ses.status)) continue;
      const sesItems = kotItems.filter(it => String(it.session_id) === String(ses.id) && !it.is_voided && ['pending', 'preparing'].includes(it.item_status));
      const matchedStations = new Set(sesItems.map(it => normalizeKotStation(it.kot_station)));
      matchedStations.forEach(st => { if (counts[st] !== undefined) counts[st] += 1; });
    }

    for (const ord of deliveryOrders) {
      if (!ord || !['accepted', 'cooking'].includes(ord.status)) continue;
      const items = Array.isArray(ord.items) ? ord.items : [];
      const matchedStations = new Set(items.map(it => normalizeKotStation(it.kot_station || inferKotStationFromDish(it.name))));
      if (matchedStations.size === 0) matchedStations.add('Main Kitchen');
      matchedStations.forEach(st => { if (counts[st] !== undefined) counts[st] += 1; });
    }

    for (const prc of parcelOrders) {
      if (!prc || !['pending', 'accepted', 'cooking', 'preparing'].includes(prc.status)) continue;
      const items = Array.isArray(prc.items) ? prc.items : [];
      const matchedStations = new Set(items.map(it => normalizeKotStation(it.kot_station || inferKotStationFromDish(it.item_name || it.name))));
      if (matchedStations.size === 0) matchedStations.add('Main Kitchen');
      matchedStations.forEach(st => { if (counts[st] !== undefined) counts[st] += 1; });
    }

    return counts;
  }, [deliveryOrders, kotItems, parcelOrders, sessions]);

  const unifiedStockGroups = useMemo(() => buildKitchenStockGroups({
    deliveryItems: stockDeliveryItems,
    dineInItems: stockDineInItems,
    parcelItems: stockParcelItems
  }), [stockDeliveryItems, stockDineInItems, stockParcelItems]);

  const outOfStockGroupsCount = useMemo(
    () => unifiedStockGroups.filter(g => g.anyOutOfStock).length,
    [unifiedStockGroups]
  );

  const scopedStockList = useMemo(() => {
    if (stockChannelScope === 'all') {
      return unifiedStockGroups.map(g => ({
        rowKey: g.key,
        itemId: g.primaryItemId,
        channel: g.primaryChannel,
        name: g.name,
        categoryName: g.categoryName,
        image_url: g.image_url || '',
        kot_station: g.kot_station,
        isAvailable: !g.anyOutOfStock,
        anyOutOfStock: g.anyOutOfStock,
        allOutOfStock: g.allOutOfStock,
        stock_out_mode: g.stock_out_mode || null,
        stock_out_date: g.stock_out_date || null,
        channels: g.channels,
        syncAllChannels: true
      }));
    }
    const sourceArr = stockChannelScope === 'delivery'
      ? stockDeliveryItems
      : (stockChannelScope === 'dine_in' ? stockDineInItems : stockParcelItems);
    return (Array.isArray(sourceArr) ? sourceArr : [])
      .map(item => ({
        rowKey: `${stockChannelScope}:${item.id}`,
        itemId: String(item.id),
        channel: stockChannelScope,
        name: String(item.name || 'Item').trim(),
        categoryName: String(item.categoryName || 'Menu').trim(),
        image_url: String(item.image_url ?? item.image ?? '').trim(),
        kot_station: normalizeKotStation(item.kot_station || inferKotStationFromDish(item.name)),
        isAvailable: item.is_available !== false,
        anyOutOfStock: item.is_available === false,
        allOutOfStock: item.is_available === false,
        stock_out_mode: item.is_available === false ? (item.stock_out_mode || 'manual') : null,
        stock_out_date: item.is_available === false ? (item.stock_out_date || null) : null,
        channels: null,
        syncAllChannels: false
      }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }, [stockChannelScope, stockDeliveryItems, stockDineInItems, stockParcelItems, unifiedStockGroups]);

  const scopedOutOfStockCount = useMemo(
    () => scopedStockList.filter(r => !r.isAvailable).length,
    [scopedStockList]
  );

  const stationScopedMenuRows = useMemo(() => {
    if (stationFilter === 'all') return scopedStockList;
    return scopedStockList.filter(row => row.kot_station === stationFilter);
  }, [scopedStockList, stationFilter]);

  const menuCategoryOptions = useMemo(() => {
    const map = new Map();
    for (const row of stationScopedMenuRows) {
      const cat = String(row?.categoryName || 'Menu').trim() || 'Menu';
      if (!map.has(cat)) {
        map.set(cat, { name: cat, total: 0, outOfStock: 0 });
      }
      const stat = map.get(cat);
      stat.total += 1;
      if (!row.isAvailable) stat.outOfStock += 1;
    }
    return Array.from(map.values()).toSorted((a, b) => a.name.localeCompare(b.name));
  }, [stationScopedMenuRows]);

  const effectiveStockCategory = useMemo(() => {
    if (stockCategoryFilter === 'all') return 'all';
    return menuCategoryOptions.some(c => c.name === stockCategoryFilter) ? stockCategoryFilter : 'all';
  }, [menuCategoryOptions, stockCategoryFilter]);

  const categoryScopedMenuStats = useMemo(() => {
    const rows = effectiveStockCategory === 'all'
      ? stationScopedMenuRows
      : stationScopedMenuRows.filter(row => String(row.categoryName || 'Menu').trim() === effectiveStockCategory);
    const out = rows.filter(r => !r.isAvailable).length;
    return { total: rows.length, inStock: rows.length - out, outOfStock: out };
  }, [effectiveStockCategory, stationScopedMenuRows]);

  const filteredStockRows = useMemo(() => {
    const q = stockSearch.trim().toLowerCase();
    return stationScopedMenuRows.filter(row => {
      if (effectiveStockCategory !== 'all' && String(row.categoryName || 'Menu').trim() !== effectiveStockCategory) return false;
      if (stockStatusFilter === 'in_stock' && !row.isAvailable) return false;
      if (stockStatusFilter === 'out_of_stock' && row.isAvailable) return false;
      if (q && !row.name.toLowerCase().includes(q) && !row.categoryName.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [effectiveStockCategory, stationScopedMenuRows, stockSearch, stockStatusFilter]);

  const handleToggleStockRow = useCallback(async (row, explicitStockOutMode = null) => {
    if (!row || togglingStockKey) return;
    unlockPortalAudio().catch(() => {});

    // When marking an available dish Out of Stock, ask Today (auto-returns 1 AM) vs Manual
    if (row.isAvailable && !explicitStockOutMode) {
      setStockOutModalState({ row, isModeSwitch: false });
      return;
    }

    const nextAvailable = explicitStockOutMode ? false : !row.isAvailable;
    const nextMode = nextAvailable ? null : (explicitStockOutMode === 'today' ? 'today' : 'manual');
    setStockOutModalState(null);
    setTogglingStockKey(row.rowKey);

    const prevDel = stockDeliveryItems;
    const prevDi = stockDineInItems;
    const prevPrc = stockParcelItems;

    // Optimistic UI update without waiting for network
    if (row.syncAllChannels && row.channels) {
      if (row.channels.delivery?.id) {
        setStockDeliveryItems(prev => applyKitchenStockPatchToList(prev, { ids: [row.channels.delivery.id], itemName: row.name, isAvailable: nextAvailable, availField: 'is_available', stockOutMode: nextMode }));
      }
      if (row.channels.dine_in?.id) {
        setStockDineInItems(prev => applyKitchenStockPatchToList(prev, { ids: [row.channels.dine_in.id], itemName: row.name, isAvailable: nextAvailable, availField: 'is_available', stockOutMode: nextMode }));
      }
      if (row.channels.parcel?.id) {
        setStockParcelItems(prev => applyKitchenStockPatchToList(prev, { ids: [row.channels.parcel.id], itemName: row.name, isAvailable: nextAvailable, availField: 'is_available', stockOutMode: nextMode }));
      }
    } else if (row.channel === 'delivery') {
      setStockDeliveryItems(prev => applyKitchenStockPatchToList(prev, { ids: [row.itemId], itemName: row.name, isAvailable: nextAvailable, availField: 'is_available', stockOutMode: nextMode }));
    } else if (row.channel === 'dine_in') {
      setStockDineInItems(prev => applyKitchenStockPatchToList(prev, { ids: [row.itemId], itemName: row.name, isAvailable: nextAvailable, availField: 'is_available', stockOutMode: nextMode }));
    } else if (row.channel === 'parcel') {
      setStockParcelItems(prev => applyKitchenStockPatchToList(prev, { ids: [row.itemId], itemName: row.name, isAvailable: nextAvailable, availField: 'is_available', stockOutMode: nextMode }));
    }

    try {
      const res = await callDineInApi('kitchen_toggle_item_stock', {
        channel: row.channel,
        itemId: row.itemId,
        itemName: row.name,
        newAvailable: nextAvailable,
        syncAllChannels: row.syncAllChannels,
        ...(nextAvailable ? {} : { stockOutMode: nextMode })
      });

      const resolvedMode = res.is_available !== false ? null : (res.stock_out_mode || nextMode || 'manual');
      const resolvedDate = res.is_available !== false ? null : (res.stock_out_date || null);
      applyStockPatch({
        item_name: res.item_name || row.name,
        is_available: res.is_available,
        stock_out_mode: resolvedMode,
        stock_out_date: resolvedDate,
        updated_delivery_ids: res.updated_delivery_ids,
        updated_dine_in_ids: res.updated_dine_in_ids,
        updated_parcel_ids: res.updated_parcel_ids
      });

      if (kitchenStockChannelRef.current) {
        kitchenStockChannelRef.current.send({
          type: 'broadcast',
          event: 'stock_toggled',
          payload: {
            item_name: res.item_name || row.name,
            is_available: res.is_available !== false,
            stock_out_mode: resolvedMode,
            stock_out_date: resolvedDate,
            updated_delivery_ids: res.updated_delivery_ids || [],
            updated_dine_in_ids: res.updated_dine_in_ids || [],
            updated_parcel_ids: res.updated_parcel_ids || []
          }
        }).catch(() => {});
      }

      const scopeTxt = row.syncAllChannels
        ? 'All Menus'
        : (row.channel === 'delivery' ? 'Delivery' : (row.channel === 'dine_in' ? 'Dine-In' : 'Parcel'));
      const modeTxt = nextAvailable ? 'IN STOCK' : (resolvedMode === 'today' ? 'OUT FOR TODAY • Back 1 AM' : 'OUT OF STOCK • Manual');
      showToast(`${row.name} marked ${modeTxt} (${scopeTxt})`);
    } catch (err) {
      setStockDeliveryItems(prevDel);
      setStockDineInItems(prevDi);
      setStockParcelItems(prevPrc);
      showToast(err.message);
    } finally {
      setTogglingStockKey('');
    }
  }, [applyStockPatch, callDineInApi, showToast, stockDeliveryItems, stockDineInItems, stockParcelItems, togglingStockKey]);

  const handleConfirmMarkAllInStock = useCallback(async () => {
    if (isMarkingAllInStock) return;
    setIsMarkingAllInStock(true);
    const scope = stockChannelScope;
    try {
      const res = await callDineInApi('kitchen_mark_all_in_stock', { scope });
      applyStockPatch({
        item_name: res.item_name || 'All Out-of-Stock Dishes',
        is_available: true,
        updated_delivery_ids: res.updated_delivery_ids,
        updated_dine_in_ids: res.updated_dine_in_ids,
        updated_parcel_ids: res.updated_parcel_ids
      });

      if (kitchenStockChannelRef.current) {
        kitchenStockChannelRef.current.send({
          type: 'broadcast',
          event: 'stock_toggled',
          payload: {
            item_name: res.item_name || 'All Out-of-Stock Dishes',
            is_available: true,
            updated_delivery_ids: res.updated_delivery_ids || [],
            updated_dine_in_ids: res.updated_dine_in_ids || [],
            updated_parcel_ids: res.updated_parcel_ids || []
          }
        }).catch(() => {});
      }

      setConfirmMarkAllOpen(false);
      showToast('All paused dishes marked Back In Stock');
    } catch (err) {
      showToast(err.message);
    } finally {
      setIsMarkingAllInStock(false);
    }
  }, [applyStockPatch, callDineInApi, isMarkingAllInStock, showToast, stockChannelScope]);

  const mergedInventoryCategories = useMemo(
    () => mergeInventoryCategoryList(inventoryCategories, inventoryItems),
    [inventoryCategories, inventoryItems]
  );

  const inventoryCounts = useMemo(() => {
    const byCategory = {};
    for (const c of mergedInventoryCategories) byCategory[c.name] = 0;
    let inStock = 0;
    let low = 0;
    let outOfStock = 0;
    for (const it of inventoryItems) {
      if (!it) continue;
      if (it.stock_status === 'out_of_stock') outOfStock += 1;
      else if (it.stock_status === 'low') low += 1;
      else inStock += 1;
      const cat = normalizeInventoryCategory(it.category, mergedInventoryCategories);
      byCategory[cat] = (byCategory[cat] || 0) + 1;
    }
    return {
      total: inventoryItems.length,
      inStock,
      low,
      outOfStock,
      alertCount: low + outOfStock,
      byCategory
    };
  }, [inventoryItems, mergedInventoryCategories]);

  const filteredInventoryItems = useMemo(() => {
    const q = invSearch.trim().toLowerCase();
    return inventoryItems
      .filter(it => {
        if (!it) return false;
        if (invCategoryFilter !== 'all' && String(it.category || '').toLowerCase() !== invCategoryFilter.toLowerCase()) return false;
        if (invStatusFilter !== 'all' && it.stock_status !== invStatusFilter) return false;
        if (q && !String(it.name || '').toLowerCase().includes(q) && !String(it.category || '').toLowerCase().includes(q)) return false;
        return true;
      })
      .toSorted((a, b) => (
        getInventoryStatusRank(a.stock_status) - getInventoryStatusRank(b.stock_status)
        || String(a.name || '').localeCompare(String(b.name || ''))
      ));
  }, [inventoryItems, invCategoryFilter, invSearch, invStatusFilter]);

  const groupedInventoryItems = useMemo(() => {
    const q = invSearch.trim();
    const cats = invCategoryFilter === 'all'
      ? mergedInventoryCategories
      : mergedInventoryCategories.filter(c => c.name.toLowerCase() === invCategoryFilter.toLowerCase());
    const knownSet = new Set(mergedInventoryCategories.map(c => c.name.toLowerCase()));
    const groups = [];
    for (const catObj of cats) {
      const catKey = catObj.name.toLowerCase();
      const catItems = filteredInventoryItems.filter(it => normalizeInventoryCategory(it.category, mergedInventoryCategories).toLowerCase() === catKey);
      if (catItems.length > 0 || (Boolean(invCategoryFilter !== 'all') && !q && invStatusFilter === 'all')) {
        groups.push({ category: catObj.name, items: catItems });
      }
    }
    if (invCategoryFilter === 'all') {
      const orphans = filteredInventoryItems.filter(it => !knownSet.has(normalizeInventoryCategory(it.category, mergedInventoryCategories).toLowerCase()));
      if (orphans.length > 0) {
        groups.push({ category: 'Other', items: orphans });
      }
    }
    return groups;
  }, [filteredInventoryItems, invCategoryFilter, invSearch, invStatusFilter, mergedInventoryCategories]);

  const handleChefInventoryStatus = useCallback(async (item, nextStatus) => {
    if (!item || !item.id || updatingInvItemId) return;
    if (item.stock_status === nextStatus) return;
    const prevStatus = item.stock_status;
    unlockPortalAudio().catch(() => {});
    const prevList = inventoryItems;
    setUpdatingInvItemId(String(item.id));

    setInventoryItems(prev => prev.map(it => {
      if (String(it.id) !== String(item.id)) return it;
      return {
        ...it,
        stock_status: nextStatus,
        ...(nextStatus === 'out_of_stock' ? { weight_value: 0, qty_value: 0, chef_alert_active: true } : {}),
        ...(nextStatus === 'low' ? { chef_alert_active: true } : {}),
        ...(nextStatus === 'in_stock' ? { chef_alert_active: false } : {})
      };
    }));

    try {
      const res = await callInventoryApi('chef_update_inventory_status', {
        itemId: item.id,
        status: nextStatus
      });
      if (res?.item) {
        const safeItem = sanitizeKitchenInventoryItem(res.item);
        if (safeItem) {
          setInventoryItems(prev => prev.map(it => (String(it.id) === String(safeItem.id) ? safeItem : it)));
        }
      }
      const statusText = nextStatus === 'out_of_stock'
        ? 'OUT OF STOCK — Admin Alerted'
        : (nextStatus === 'low' ? 'LOW — Admin Alerted' : 'IN STOCK');
      showToast(`${item.name} marked ${statusText}`);

      if (nextStatus === 'out_of_stock' && prevStatus !== 'out_of_stock' && Array.isArray(item.linked_dish_names) && item.linked_dish_names.length > 0) {
        setLinkedDishCascadeModal(cur => (cur && String(cur.item?.id) === String(item.id)
          ? cur
          : { item, selectedDishNames: [...item.linked_dish_names] }));
      }
    } catch (err) {
      setInventoryItems(prevList);
      showToast(err.message);
    } finally {
      setUpdatingInvItemId('');
    }
  }, [callInventoryApi, inventoryItems, showToast, updatingInvItemId]);

  const handleChefStepQuantity = useCallback((item, direction) => {
    if (!item || !item.id || updatingInvItemId) return;
    unlockPortalAudio().catch(() => {});
    const idKey = String(item.id);
    const existing = pendingInvStepRef.current.get(idKey);
    const curStateItem = existing
      ? applyChefStepOptimistic(existing.baselineItem, existing.weightDelta, existing.qtyDelta)
      : item;

    const step = computeInventoryStepDelta(curStateItem, direction);
    if (direction < 0 && step.weightDelta === 0 && step.qtyDelta === 0) return;
    if (direction < 0 && Number(curStateItem.weight_value || 0) <= 0 && Number(curStateItem.qty_value || 0) <= 0) return;

    const baselineItem = existing ? existing.baselineItem : { ...item };
    const nextQtyDelta = round2((existing ? existing.qtyDelta : 0) + step.qtyDelta);
    const nextWeightDelta = round2((existing ? existing.weightDelta : 0) + step.weightDelta);

    if (existing?.timerId) clearTimeout(existing.timerId);

    const optimistic = applyChefStepOptimistic(baselineItem, nextWeightDelta, nextQtyDelta);
    setInventoryItems(prev => prev.map(it => (String(it.id) === idKey ? optimistic : it)));

    const timerId = setTimeout(async () => {
      const snap = pendingInvStepRef.current.get(idKey);
      pendingInvStepRef.current.delete(idKey);
      if (!snap) return;

      const finalOpt = applyChefStepOptimistic(snap.baselineItem, snap.weightDelta, snap.qtyDelta);
      const actualW = round2((Number(finalOpt.weight_value) || 0) - (Number(snap.baselineItem.weight_value) || 0));
      const actualQ = round2((Number(finalOpt.qty_value) || 0) - (Number(snap.baselineItem.qty_value) || 0));

      if (actualW === 0 && actualQ === 0) {
        if (!pendingInvStepRef.current.has(idKey)) {
          setInventoryItems(prev => prev.map(it => (String(it.id) === idKey ? snap.baselineItem : it)));
        }
        return;
      }

      inFlightInvStepIdsRef.current.add(idKey);
      try {
        const res = await callInventoryApi('chef_adjust_quantity', {
          itemId: snap.baselineItem.id,
          weightDelta: actualW,
          qtyDelta: actualQ
        });
        inFlightInvStepIdsRef.current.delete(idKey);

        const serverSafe = res?.item ? sanitizeKitchenInventoryItem(res.item) : null;
        if (serverSafe) {
          const newerPending = pendingInvStepRef.current.get(idKey);
          if (newerPending) {
            newerPending.baselineItem = serverSafe;
            const merged = applyChefStepOptimistic(serverSafe, newerPending.weightDelta, newerPending.qtyDelta);
            setInventoryItems(prev => prev.map(it => (String(it.id) === idKey ? merged : it)));
          } else {
            setInventoryItems(prev => prev.map(it => (String(it.id) === idKey ? serverSafe : it)));
          }

          if (serverSafe.stock_status === 'out_of_stock' && snap.baselineItem.stock_status !== 'out_of_stock') {
            showToast(`${serverSafe.name} now OUT OF STOCK — Admin Alerted`);
            if (Array.isArray(serverSafe.linked_dish_names) && serverSafe.linked_dish_names.length > 0) {
              setLinkedDishCascadeModal(cur => (cur && String(cur.item?.id) === String(serverSafe.id)
                ? cur
                : { item: serverSafe, selectedDishNames: [...serverSafe.linked_dish_names] }));
            }
          } else if (serverSafe.stock_status === 'low' && snap.baselineItem.stock_status !== 'low') {
            showToast(`${serverSafe.name} running LOW — Admin Alerted`);
          }
        }
      } catch (err) {
        inFlightInvStepIdsRef.current.delete(idKey);
        if (!pendingInvStepRef.current.has(idKey)) {
          setInventoryItems(prev => prev.map(it => (String(it.id) === idKey ? snap.baselineItem : it)));
        }
        showToast(err.message);
      }
    }, 600);

    pendingInvStepRef.current.set(idKey, {
      baselineItem,
      qtyDelta: nextQtyDelta,
      weightDelta: nextWeightDelta,
      timerId
    });
  }, [callInventoryApi, showToast, updatingInvItemId]);

  const handleConfirmLinkedDishCascade = useCallback(async () => {
    if (!linkedDishCascadeModal || isSubmittingCascade) return;
    const selectedNames = Array.isArray(linkedDishCascadeModal.selectedDishNames)
      ? linkedDishCascadeModal.selectedDishNames.filter(Boolean)
      : [];
    if (selectedNames.length === 0) {
      setLinkedDishCascadeModal(null);
      return;
    }
    setIsSubmittingCascade(true);
    let pausedCount = 0;

    try {
      for (const dishName of selectedNames) {
        const matched = unifiedStockGroups.find(g => String(g.name || '').trim().toLowerCase() === String(dishName).trim().toLowerCase());
        const res = await callDineInApi('kitchen_toggle_item_stock', {
          channel: matched?.primaryChannel || 'delivery',
          itemId: matched?.primaryItemId || '',
          itemName: matched?.name || dishName,
          newAvailable: false,
          syncAllChannels: true
        });
        const patchPayload = {
          item_name: res.item_name || matched?.name || dishName,
          is_available: false,
          updated_delivery_ids: res.updated_delivery_ids || [],
          updated_dine_in_ids: res.updated_dine_in_ids || [],
          updated_parcel_ids: res.updated_parcel_ids || []
        };
        applyStockPatch(patchPayload);
        if (kitchenStockChannelRef.current) {
          kitchenStockChannelRef.current.send({
            type: 'broadcast',
            event: 'stock_toggled',
            payload: patchPayload
          }).catch(() => {});
        }
        pausedCount += 1;
      }
      setLinkedDishCascadeModal(null);
      showToast(`Paused ${pausedCount} linked dish(es) on Menu Stock`);
    } catch (err) {
      showToast(err.message);
    } finally {
      setIsSubmittingCascade(false);
    }
  }, [applyStockPatch, callDineInApi, isSubmittingCascade, linkedDishCascadeModal, showToast, unifiedStockGroups]);

  const activeTicketCountPreAuth = activeDeliveryOrders.length + activeDineInCards.length + activeParcelOrders.length;

  useEffect(() => {
    if (authToken) {
      setNativeShiftState({
        active: true,
        role: 'kitchen-in',
        token: authToken
      });
    } else {
      stopNativeAlarm();
      setNativeShiftState({ active: false, role: 'kitchen-in', token: '' });
    }
  }, [authToken]);

  useEffect(() => {
    if (!authToken) return;
    const statusText = activeTicketCountPreAuth > 0
      ? `SMM Kitchen Live • ${activeTicketCountPreAuth} Active Ticket${activeTicketCountPreAuth === 1 ? '' : 's'}`
      : 'SMM Kitchen Live • Listening for Tickets';
    updateNativeOngoingStatus(activeTicketCountPreAuth, statusText);
  }, [authToken, activeTicketCountPreAuth]);

  if (!authToken) {
    return (
      <div className="kds-shell kds-lock-screen" data-kds-theme={kdsTheme}>
        <form className="kds-lock-card" onSubmit={handleKdsPinLogin}>
          <div className="kds-lock-crest">
            <img src="/images/taj-logo.png?v=3" alt="SMM Taj Imperia" />
          </div>
          <div className="kds-lock-eyebrow">SMM TAJ IMPERIA • FOODBLIZ KDS</div>
          <h1 className="kds-lock-title">Kitchen Inside (KDS)</h1>
          <p className="kds-lock-subtitle">
            Enter your Kitchen or Store Manager PIN to stream live Delivery, Dine-In &amp; Parcel KOTs.
          </p>
          <input
            type="password"
            inputMode="numeric"
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            placeholder="Enter Kitchen PIN"
            className="kds-lock-input"
            autoFocus
          />
          {pinError && <div className="kds-lock-error" role="alert">{pinError}</div>}
          <button type="submit" className="kds-lock-submit" disabled={isLoggingIn}>
            {isLoggingIn ? 'Unlocking Screen...' : 'Unlock Kitchen Screen'}
          </button>
        </form>
      </div>
    );
  }

  const totalActiveCount = activeDeliveryOrders.length + activeDineInCards.length + activeParcelOrders.length;
  const totalCompletedCount = completedDeliveryOrders.length + completedDineInCards.length + completedParcelOrders.length;
  const shownDineIn = (channelFilter === 'all' || channelFilter === 'dine-in')
    ? (viewTab === 'active' ? activeDineInCards : completedDineInCards)
    : [];
  const shownDelivery = (channelFilter === 'all' || channelFilter === 'delivery')
    ? (viewTab === 'active' ? activeDeliveryOrders : completedDeliveryOrders)
    : [];
  const shownParcel = (channelFilter === 'all' || channelFilter === 'parcel')
    ? (viewTab === 'active' ? activeParcelOrders : completedParcelOrders)
    : [];

  return (
    <div className="kds-shell" data-kds-theme={kdsTheme}>
      {/* SINGLE CLEAN TOP HEADER BAR (Matching SMM Admin Header) */}
      <header className="kds-topbar">
        <div className="kds-topbar-inner">
          <div className="kds-brand">
            <div className="kds-logo-bubble">
              <img src="/images/taj-logo.png?v=3" alt="SMM Taj Imperia" />
            </div>
            <div className="kds-brand-copy">
              <div className="kds-brand-title">
                <span>SMM Taj</span> <span className="kds-brand-gold">Imperia</span>
              </div>
              <div className="kds-brand-sub-tag">Kitchen Inside</div>
            </div>
          </div>

          {/* Center Floating Pill Switcher (Identical to Admin's Mode Switcher) */}
          <nav className="kds-channel-switcher" aria-label="Channel Filter Switcher">
            <button
              type="button"
              className={`kds-switch-btn ${channelFilter === 'all' ? 'active' : ''}`}
              onClick={() => { setChannelFilter('all'); if (viewTab === 'menu-stock') setViewTab('active'); }}
            >
              <span>All Active</span>
              <span className="kds-sw-badge is-neutral">{totalActiveCount}</span>
            </button>
            <button
              type="button"
              className={`kds-switch-btn ${channelFilter === 'delivery' ? 'active' : ''}`}
              onClick={() => { setChannelFilter('delivery'); if (viewTab === 'menu-stock') setViewTab('active'); }}
            >
              <Package size={14} />
              <span>Delivery • PACK</span>
              <span className="kds-sw-badge is-delivery">{activeDeliveryOrders.length}</span>
            </button>
            <button
              type="button"
              className={`kds-switch-btn ${channelFilter === 'dine-in' ? 'active' : ''}`}
              onClick={() => { setChannelFilter('dine-in'); if (viewTab === 'menu-stock') setViewTab('active'); }}
            >
              <Utensils size={14} />
              <span>Dine-In • PLATE</span>
              <span className="kds-sw-badge is-dinein">{activeDineInCards.length}</span>
            </button>
            <button
              type="button"
              className={`kds-switch-btn ${channelFilter === 'parcel' ? 'active' : ''}`}
              onClick={() => { setChannelFilter('parcel'); if (viewTab === 'menu-stock') setViewTab('active'); }}
            >
              <Flame size={14} />
              <span>Parcel • PACK</span>
              <span className="kds-sw-badge is-parcel">{activeParcelOrders.length}</span>
            </button>
          </nav>

          {/* Right Status Pill + Sleek Icon Controls */}
          <div className="kds-topbar-right">
            <div className="kds-status-island" title={wakeLocked ? 'Wake Lock active — screen stays awake' : 'Realtime kitchen sync connected'}>
              <span className="kds-status-dot" />
              <span>{wakeLocked ? 'Kitchen Awake' : 'Live Kitchen'}</span>
            </div>

            <button
              type="button"
              className={`kds-circle-btn ${soundEnabled ? '' : 'is-muted'}`}
              onClick={() => {
                unlockPortalAudio();
                setSoundEnabled(s => {
                  const next = !s;
                  if (!next) stopNativeAlarm();
                  return next;
                });
              }}
              title={soundEnabled ? 'Mute kitchen chime' : 'Enable kitchen chime'}
              aria-label="Toggle kitchen sound"
            >
              {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>
            <button
              type="button"
              className="kds-circle-btn"
              onClick={() => loadKdsBootstrap()}
              title="Manual refresh"
              aria-label="Refresh tickets"
            >
              <RefreshCw size={16} />
            </button>
            <button
              type="button"
              className="kds-circle-btn"
              onClick={() => setKdsTheme(t => (t === 'light' ? 'olive-dark' : 'light'))}
              title={kdsTheme === 'light' ? 'Switch to FoodBliz Charcoal Dark' : 'Switch to FoodBliz Warm Ivory'}
              aria-label="Toggle kitchen theme"
            >
              {kdsTheme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            </button>
            <button
              type="button"
              className="kds-circle-btn is-lock"
              onClick={() => { flushPendingInvSteps({ useKeepalive: true }); releaseWakeLock().catch(() => {}); setAuthToken(''); }}
              title="Lock kitchen screen"
              aria-label="Lock screen"
            >
              <Lock size={16} />
            </button>
          </div>
        </div>
      </header>

      {/* FLOATING WHITE ROUNDED LEFT SIDEBAR RAIL (Matching Admin Left Rail) */}
      <aside className="kds-floating-rail" aria-label="Kitchen View Navigation">
        <div className="kds-floating-capsule">
          <button
            type="button"
            className={`kds-rail-btn ${viewTab === 'active' ? 'active' : ''}`}
            onClick={() => setViewTab('active')}
            title="Active KOT Tickets"
          >
            <span className="kds-rail-bubble">
              <ClipboardList size={20} />
              {totalActiveCount > 0 && <span className="kds-rail-badge is-olive">{totalActiveCount}</span>}
            </span>
            <span className="kds-rail-label">Tickets</span>
          </button>

          <button
            type="button"
            className={`kds-rail-btn ${viewTab === 'completed' ? 'active' : ''}`}
            onClick={() => setViewTab('completed')}
            title="Completed Tickets"
          >
            <span className="kds-rail-bubble">
              <CheckCircle2 size={20} />
              {totalCompletedCount > 0 && <span className="kds-rail-badge is-muted">{totalCompletedCount}</span>}
            </span>
            <span className="kds-rail-label">Done</span>
          </button>

          <button
            type="button"
            className={`kds-rail-btn ${viewTab === 'menu-stock' ? 'active' : ''}`}
            onClick={() => setViewTab(v => (v === 'menu-stock' ? 'active' : 'menu-stock'))}
            aria-label="Stock Control"
            title="Menu Stock & Inventory Stock"
          >
            <span className="kds-rail-bubble">
              <Layers size={20} />
              {(outOfStockGroupsCount + inventoryCounts.alertCount) > 0 && (
                <span className="kds-rail-badge is-danger">{outOfStockGroupsCount + inventoryCounts.alertCount}</span>
              )}
            </span>
            <span className="kds-rail-label">Stock</span>
          </button>
        </div>
      </aside>

      {/* MAIN CONTENT STAGE */}
      <div className="kds-main">
        {toastMsg && (
          <div className="kds-toast-pill" role="status">
            {toastMsg}
          </div>
        )}

        {viewTab !== 'menu-stock' && (
          /* SIGNATURE OLIVE-GOLD HERO BAR: ALL-DAY BATCH COOKING + STATION PILLS */
          <section className="kds-hero-banner" aria-label="All-Day Batch Cooking Summary & Stations">
            <div className="kds-hero-left">
              <div className="kds-hero-eyebrow">
                {viewTab === 'completed' ? 'COMPLETED & READY ORDERS • STATION VIEW' : 'ALL-DAY BATCH COOKING'}
              </div>
              {viewTab === 'completed' ? (
                <div className="kds-hero-clear-state">
                  Showing {totalCompletedCount} ready &amp; finished ticket{totalCompletedCount === 1 ? '' : 's'} — filter by station or channel
                </div>
              ) : batchSummary.length === 0 ? (
                <div className="kds-hero-clear-state">Kitchen Clear — Ready for Incoming Orders</div>
              ) : (
                <div className="kds-batch-chips-row">
                  {batchSummary.map(row => (
                    <span key={row.name} className="kds-batch-chip">
                      <span>{row.name}</span>
                      <strong>×{row.qty}</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="kds-hero-stations" aria-label="Station Filter">
              <button
                type="button"
                className={`kds-station-pill ${stationFilter === 'all' ? 'active' : ''}`}
                onClick={() => setStationFilter('all')}
              >
                <span>All Stations</span>
                {viewTab === 'active' && totalActiveCount > 0 && (
                  <span className="kds-station-count">{totalActiveCount}</span>
                )}
              </button>
              {DINE_IN_STATIONS.map(st => (
                <button
                  key={st}
                  type="button"
                  className={`kds-station-pill ${stationFilter === st ? 'active' : ''}`}
                  onClick={() => setStationFilter(st)}
                >
                  <span>{st}</span>
                  {viewTab === 'active' && stationActiveCounts[st] > 0 && (
                    <span className="kds-station-count">{stationActiveCounts[st]}</span>
                  )}
                </button>
              ))}
            </div>
          </section>
        )}

        {viewTab === 'menu-stock' ? (
          <section
            className={`kds-stock-workspace ${stockScreenTab === 'inventory' ? 'is-sehri-inv-workspace' : ''}`}
            aria-label="Read-Only Kitchen Menu Stock Control"
          >
            {newOrderBannerInStock && (
              <button
                type="button"
                className="kds-new-order-banner"
                onClick={() => {
                  setNewOrderBannerInStock(false);
                  setViewTab('active');
                }}
              >
                <BellRing size={18} />
                <span>New Order Arrived — Back to Tickets</span>
              </button>
            )}

            <div className={`kds-stock-head-row ${stockScreenTab === 'inventory' ? 'is-sehri-inv-head' : ''}`}>
              <div className={stockScreenTab === 'inventory' ? 'kds-inv-sehri-title-wrap' : ''}>
                {stockScreenTab === 'inventory' && (
                  <div className="kds-inv-sehri-icon-box" aria-hidden="true">
                    <Package size={20} />
                  </div>
                )}
                <div>
                  <div className="kds-inv-sehri-title-line">
                    <h1 className="kds-view-heading">
                      {stockScreenTab === 'inventory' ? 'Inventory Stock' : 'Menu Stock'}
                    </h1>
                    {stockScreenTab === 'inventory' && (
                      <span className="kds-inv-sehri-live-tag">KITCHEN LIVE</span>
                    )}
                  </div>
                  <p className="kds-view-sub">
                    {stockScreenTab === 'inventory'
                      ? 'Tap − as stock is used, + to undo, or set IN STOCK / LOW / OUT OF STOCK to alert Admin.'
                      : 'Read-only kitchen availability control synced live across Delivery, Dine-In & Parcel.'}
                  </p>
                </div>
              </div>

              <div className="kds-stock-head-actions">
                <div className="kds-channel-switcher kds-stock-mode-switcher" role="tablist" aria-label="Stock View Switcher">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={stockScreenTab === 'menu'}
                    className={`kds-switch-btn ${stockScreenTab === 'menu' ? 'active' : ''}`}
                    onClick={() => setStockScreenTab('menu')}
                  >
                    <span>Menu Stock</span>
                    {outOfStockGroupsCount > 0 && (
                      <span className="kds-sw-badge is-delivery">{outOfStockGroupsCount}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={stockScreenTab === 'inventory'}
                    className={`kds-switch-btn ${stockScreenTab === 'inventory' ? 'active' : ''}`}
                    onClick={() => setStockScreenTab('inventory')}
                  >
                    <span>Inventory Stock</span>
                    {inventoryCounts.alertCount > 0 && (
                      <span className={`kds-sw-badge ${inventoryCounts.outOfStock > 0 ? 'is-delivery' : 'is-parcel'}`}>
                        {inventoryCounts.alertCount}
                      </span>
                    )}
                  </button>
                </div>

                {stockScreenTab === 'menu' && (scopedOutOfStockCount >= 1 || outOfStockGroupsCount >= 1) && (
                  <button
                    type="button"
                    className="kds-stock-reset-btn"
                    onClick={() => setConfirmMarkAllOpen(true)}
                  >
                    <RotateCcw size={16} />
                    <span>Mark All Back In Stock</span>
                  </button>
                )}
              </div>
            </div>

            {stockScreenTab === 'inventory' ? (
              <>
                <div className="kds-stock-filter-card is-sehri-inv-control">
                  {/* 4 Click-to-Filter Sehri Summary Tiles (Zero Prices / Zero Suppliers) */}
                  <div className="kds-inv-sehri-kpis">
                    <button
                      type="button"
                      onClick={() => setInvStatusFilter('all')}
                      className={`kds-inv-kpi-tile is-all ${invStatusFilter === 'all' ? 'active' : ''}`}
                    >
                      <div className="kds-inv-kpi-top">
                        <span>ALL ITEMS</span>
                        <Boxes size={15} />
                      </div>
                      <strong className="kds-inv-kpi-val">{inventoryCounts.total}</strong>
                      <small>{mergedInventoryCategories.length} categories</small>
                    </button>

                    <button
                      type="button"
                      onClick={() => setInvStatusFilter(f => (f === 'in_stock' ? 'all' : 'in_stock'))}
                      className={`kds-inv-kpi-tile is-in ${invStatusFilter === 'in_stock' ? 'active' : ''}`}
                    >
                      <div className="kds-inv-kpi-top">
                        <span>IN STOCK</span>
                        <PackageCheck size={15} />
                      </div>
                      <strong className="kds-inv-kpi-val">{inventoryCounts.inStock}</strong>
                      <small>Available now</small>
                    </button>

                    <button
                      type="button"
                      onClick={() => setInvStatusFilter(f => (f === 'low' ? 'all' : 'low'))}
                      className={`kds-inv-kpi-tile is-low ${invStatusFilter === 'low' ? 'active' : ''}`}
                    >
                      <div className="kds-inv-kpi-top">
                        <span>LOW</span>
                        <AlertTriangle size={15} />
                      </div>
                      <strong className="kds-inv-kpi-val">{inventoryCounts.low}</strong>
                      <small>Running low</small>
                    </button>

                    <button
                      type="button"
                      onClick={() => setInvStatusFilter(f => (f === 'out_of_stock' ? 'all' : 'out_of_stock'))}
                      className={`kds-inv-kpi-tile is-out ${invStatusFilter === 'out_of_stock' ? 'active' : ''}`}
                    >
                      <div className="kds-inv-kpi-top">
                        <span>OUT OF STOCK</span>
                        <PackageX size={15} />
                      </div>
                      <strong className="kds-inv-kpi-val">{inventoryCounts.outOfStock}</strong>
                      <small>Needs restock</small>
                    </button>
                  </div>

                  <div className="kds-stock-top-row">
                    <div className="kds-stock-search-wrap">
                      <Search size={17} className="kds-stock-search-icon" />
                      <input
                        type="search"
                        className="kds-stock-search"
                        value={invSearch}
                        onChange={(e) => setInvSearch(e.target.value)}
                        placeholder="Search vegs, meat, paneer, masala, parcel boxes..."
                      />
                      {invSearch && (
                        <button
                          type="button"
                          className="kds-search-clear-btn"
                          onClick={() => setInvSearch('')}
                          aria-label="Clear inventory search"
                          title="Clear search"
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>

                    <div className="kds-soft-pills is-sehri-seg" aria-label="Inventory Status Filter">
                      <button
                        type="button"
                        className={`kds-soft-pill ${invStatusFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setInvStatusFilter('all')}
                      >
                        All ({inventoryCounts.total})
                      </button>
                      <button
                        type="button"
                        className={`kds-soft-pill is-in-stock ${invStatusFilter === 'in_stock' ? 'active' : ''}`}
                        onClick={() => setInvStatusFilter('in_stock')}
                      >
                        In Stock ({inventoryCounts.inStock})
                      </button>
                      <button
                        type="button"
                        className={`kds-soft-pill is-low-stock ${invStatusFilter === 'low' ? 'active' : ''}`}
                        onClick={() => setInvStatusFilter('low')}
                      >
                        Low ({inventoryCounts.low})
                      </button>
                      <button
                        type="button"
                        className={`kds-soft-pill is-out-stock ${invStatusFilter === 'out_of_stock' ? 'active' : ''}`}
                        onClick={() => setInvStatusFilter('out_of_stock')}
                      >
                        Out of Stock ({inventoryCounts.outOfStock})
                      </button>
                    </div>
                  </div>

                  <div className="kds-stock-filters-row is-sehri-cat-row">
                    <span className="kds-inv-cat-row-label">
                      <Layers size={13} />
                      <span>Categories:</span>
                    </span>
                    <div className="kds-soft-pills" aria-label="Inventory Category Filter">
                      <button
                        type="button"
                        className={`kds-soft-pill ${invCategoryFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setInvCategoryFilter('all')}
                      >
                        All ({inventoryCounts.total})
                      </button>
                      {mergedInventoryCategories.map(catObj => {
                        const cat = catObj.name;
                        const activeMatch = invCategoryFilter.toLowerCase() === cat.toLowerCase();
                        return (
                          <button
                            key={cat}
                            type="button"
                            className={`kds-soft-pill is-cat-pill ${activeMatch ? 'active' : ''}`}
                            onClick={() => setInvCategoryFilter(cat)}
                          >
                            {cat} ({inventoryCounts.byCategory[cat] || 0})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {inventoryLoaded && inventoryCounts.alertCount > 0 && (
                  <div className={`kds-inv-alert-strip ${inventoryCounts.outOfStock > 0 ? 'is-danger' : 'is-warn'}`}>
                    <div className="kds-inv-alert-copy">
                      <AlertTriangle size={16} />
                      <span>
                        <strong>{inventoryCounts.alertCount} Alert{inventoryCounts.alertCount === 1 ? '' : 's'} Active:</strong>{' '}
                        {inventoryCounts.outOfStock > 0 ? `${inventoryCounts.outOfStock} Out of Stock` : ''}
                        {inventoryCounts.outOfStock > 0 && inventoryCounts.low > 0 ? ' • ' : ''}
                        {inventoryCounts.low > 0 ? `${inventoryCounts.low} Running Low` : ''}
                        {' '}— Admin Notified
                      </span>
                    </div>
                    <div className="kds-inv-alert-actions">
                      {inventoryCounts.outOfStock > 0 && (
                        <button
                          type="button"
                          className={`kds-soft-pill is-out-stock ${invStatusFilter === 'out_of_stock' ? 'active' : ''}`}
                          onClick={() => setInvStatusFilter(f => (f === 'out_of_stock' ? 'all' : 'out_of_stock'))}
                        >
                          {invStatusFilter === 'out_of_stock' ? 'Show All' : `View Out (${inventoryCounts.outOfStock})`}
                        </button>
                      )}
                      {inventoryCounts.low > 0 && (
                        <button
                          type="button"
                          className={`kds-soft-pill is-low-stock ${invStatusFilter === 'low' ? 'active' : ''}`}
                          onClick={() => setInvStatusFilter(f => (f === 'low' ? 'all' : 'low'))}
                        >
                          {invStatusFilter === 'low' ? 'Show All' : `View Low (${inventoryCounts.low})`}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {!inventoryLoaded ? (
                  <div className="kds-stock-empty">Loading kitchen inventory stock...</div>
                ) : inventoryItems.length === 0 ? (
                  <div className="kds-stock-empty">
                    No raw inventory items configured yet. Ask Admin to set up staples in the Inventory tab.
                  </div>
                ) : groupedInventoryItems.length === 0 ? (
                  <div className="kds-stock-empty">
                    <div>No matching raw inventory items found.</div>
                    {(invSearch || invCategoryFilter !== 'all' || invStatusFilter !== 'all') && (
                      <button
                        type="button"
                        className="kds-empty-reset-btn"
                        onClick={() => {
                          setInvSearch('');
                          setInvCategoryFilter('all');
                          setInvStatusFilter('all');
                        }}
                      >
                        Reset Filters
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="kds-inv-cat-sections">
                    {groupedInventoryItems.map(({ category, items: catItems }) => {
                      const catOutCount = catItems.filter(i => i.stock_status === 'out_of_stock').length;
                      const catLowCount = catItems.filter(i => i.stock_status === 'low').length;
                      return (
                        <section key={category} className="kds-inv-cat-group">
                          <header className="kds-inv-cat-head">
                            <div className="kds-inv-cat-title-wrap">
                              <h3 className="kds-inv-cat-title">{category}</h3>
                              <span className="kds-inv-cat-count">
                                {catItems.length} {catItems.length === 1 ? 'item' : 'items'}
                              </span>
                              {catOutCount > 0 && (
                                <span className="kds-inv-cat-badge is-out">{catOutCount} out of stock</span>
                              )}
                              {catLowCount > 0 && (
                                <span className="kds-inv-cat-badge is-low">{catLowCount} low</span>
                              )}
                            </div>
                          </header>

                          {catItems.length === 0 ? (
                            <div className="kds-stock-empty is-inline">No items inside {category} yet.</div>
                          ) : (
                            <div className="kds-inv-grid">
                              {catItems.map(item => {
                                const isBusy = updatingInvItemId === String(item.id);
                                const isOos = item.stock_status === 'out_of_stock';
                                const isLow = item.stock_status === 'low';
                                const isIn = item.stock_status === 'in_stock';
                                const progress = getInventoryProgressMeta(item);
                                const stepInfo = getInventoryStepIncrement(item);
                                const isAtZero = Number(item.weight_value || 0) <= 0 && Number(item.qty_value || 0) <= 0;
                                const linkedNames = Array.isArray(item.linked_dish_names) ? item.linked_dish_names.filter(Boolean) : [];
                                const linkedPreview = linkedNames.length > 0
                                  ? `${linkedNames.slice(0, 2).join(', ')}${linkedNames.length > 2 ? ` +${linkedNames.length - 2}` : ''}`
                                  : '';
                                const ratioHint = normalizeTrackingMode(item.tracking_mode) === 'both' && Number(item.unit_weight_ratio || 0) > 0
                                  ? `1 ${item.qty_unit || 'unit'} = ${item.unit_weight_ratio} ${item.weight_unit || 'kg'}`
                                  : '';
                                const safeImgUrl = sanitizeInventoryImageUrl(item.image_url);
                                return (
                                  <article
                                    key={item.id}
                                    className={`kds-inv-card ${isOos ? 'is-out' : (isLow ? 'is-low' : 'is-in')}`}
                                  >
                                    <div className="kds-inv-card-left">
                                      <div className="kds-inv-card-top">
                                        <div className="kds-inv-identity">
                                          <span
                                            className={`kds-inv-live-dot ${isOos ? 'is-out' : (isLow ? 'is-low' : 'is-in')}`}
                                            aria-hidden="true"
                                          />
                                          {safeImgUrl ? (
                                            <img
                                              className="kds-inv-thumb"
                                              src={safeImgUrl}
                                              alt={item.name}
                                              loading="lazy"
                                            />
                                          ) : (
                                            <span className="kds-inv-thumb-fallback" aria-hidden="true">
                                              {String(item.name || '?').trim().charAt(0).toUpperCase()}
                                            </span>
                                          )}
                                          <div className="kds-inv-title-wrap">
                                            <div className="kds-inv-name-row">
                                              <span className="kds-inv-name">{item.name}</span>
                                              <span className={`kds-inv-stock-pill ${isOos ? 'is-zero' : (isLow ? 'is-low' : '')}`}>
                                                {formatInventoryStock(item)}
                                              </span>
                                            </div>
                                            <div className="kds-inv-meta-badges">
                                              <span className="kds-stock-meta-pill">{item.category}</span>
                                              {ratioHint && (
                                                <span className="kds-inv-ratio-chip">{ratioHint}</span>
                                              )}
                                              {linkedPreview && (
                                                <span className="kds-inv-linked-chip" title={linkedNames.join(', ')}>
                                                  Dishes: {linkedPreview}
                                                </span>
                                              )}
                                            </div>
                                          </div>
                                        </div>
                                      </div>

                                      <div className="kds-inv-progress-wrap is-row-bar">
                                        <div className="kds-inv-progress-head">
                                          <span>{progress.primaryText}</span>
                                          <span>{progress.percent}%</span>
                                        </div>
                                        <div
                                          className="kds-inv-progress-track"
                                          role="progressbar"
                                          aria-valuenow={progress.percent}
                                          aria-valuemin={0}
                                          aria-valuemax={100}
                                        >
                                          <div
                                            className={`kds-inv-progress-fill is-${progress.tone}`}
                                            style={{ width: `${progress.percent}%` }}
                                          />
                                        </div>
                                      </div>
                                    </div>

                                    <div className="kds-inv-card-right">
                                      <div className="kds-inv-stepper-bar" aria-label={`Adjust stock for ${item.name}`}>
                                        <button
                                          type="button"
                                          disabled={isBusy || isAtZero}
                                          className="kds-inv-step-btn is-minus"
                                          onClick={() => handleChefStepQuantity(item, -1)}
                                          title={`Use / Reduce by ${stepInfo.label}`}
                                        >
                                          − {stepInfo.label}
                                        </button>
                                        <span className="kds-inv-step-mid-txt">Use / Undo</span>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          className="kds-inv-step-btn is-undo-plus"
                                          onClick={() => handleChefStepQuantity(item, 1)}
                                          title={`Undo accidental reduction by ${stepInfo.label}`}
                                        >
                                          + {stepInfo.label}
                                        </button>
                                      </div>

                                      <div className="kds-inv-toggle-bar" role="group" aria-label={`Set stock status for ${item.name}`}>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          className={`kds-inv-state-btn is-in ${isIn ? 'active' : ''}`}
                                          onClick={() => handleChefInventoryStatus(item, 'in_stock')}
                                        >
                                          IN STOCK
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          className={`kds-inv-state-btn is-low ${isLow ? 'active' : ''}`}
                                          onClick={() => handleChefInventoryStatus(item, 'low')}
                                        >
                                          LOW
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          className={`kds-inv-state-btn is-out ${isOos ? 'active' : ''}`}
                                          onClick={() => handleChefInventoryStatus(item, 'out_of_stock')}
                                        >
                                          OUT OF STOCK
                                        </button>
                                      </div>
                                    </div>
                                  </article>
                                );
                              })}
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <>
                {/* Frosted Filter Container (Matches Dine-In Menu Craftsmanship) */}
                <div className="kds-stock-filter-card">
                  <div className="kds-stock-top-row">
                    <div className="kds-stock-search-wrap">
                      <Search size={17} className="kds-stock-search-icon" />
                      <input
                        type="search"
                        className="kds-stock-search"
                        value={stockSearch}
                        onChange={(e) => setStockSearch(e.target.value)}
                        placeholder="Search dish to mark Out of Stock..."
                      />
                      {stockSearch && (
                        <button
                          type="button"
                          className="kds-search-clear-btn"
                          onClick={() => setStockSearch('')}
                          aria-label="Clear dish search"
                          title="Clear search"
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>

                    <div className="kds-scope-seg" aria-label="Channel Scope">
                      <button
                        type="button"
                        className={`kds-seg-btn ${stockChannelScope === 'all' ? 'active' : ''}`}
                        onClick={() => setStockChannelScope('all')}
                      >
                        All Menus (Sync)
                      </button>
                      <button
                        type="button"
                        className={`kds-seg-btn ${stockChannelScope === 'delivery' ? 'active' : ''}`}
                        onClick={() => setStockChannelScope('delivery')}
                      >
                        Delivery
                      </button>
                      <button
                        type="button"
                        className={`kds-seg-btn ${stockChannelScope === 'dine_in' ? 'active' : ''}`}
                        onClick={() => setStockChannelScope('dine_in')}
                      >
                        Dine-In
                      </button>
                      <button
                        type="button"
                        className={`kds-seg-btn ${stockChannelScope === 'parcel' ? 'active' : ''}`}
                        onClick={() => setStockChannelScope('parcel')}
                      >
                        Parcel
                      </button>
                    </div>
                  </div>

                  <div className="kds-stock-filters-row">
                    <div className="kds-soft-pills" aria-label="Stock Availability Filter">
                      <button
                        type="button"
                        className={`kds-soft-pill ${stockStatusFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setStockStatusFilter('all')}
                      >
                        All Items ({categoryScopedMenuStats.total})
                      </button>
                      <button
                        type="button"
                        className={`kds-soft-pill is-in-stock ${stockStatusFilter === 'in_stock' ? 'active' : ''}`}
                        onClick={() => setStockStatusFilter('in_stock')}
                      >
                        In Stock ({categoryScopedMenuStats.inStock})
                      </button>
                      <button
                        type="button"
                        className={`kds-soft-pill is-out-stock ${stockStatusFilter === 'out_of_stock' ? 'active' : ''}`}
                        onClick={() => setStockStatusFilter('out_of_stock')}
                      >
                        Out of Stock ({categoryScopedMenuStats.outOfStock})
                      </button>
                    </div>

                    <div className="kds-soft-pills" aria-label="Station Stock Filter">
                      <button
                        type="button"
                        className={`kds-soft-pill ${stationFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setStationFilter('all')}
                      >
                        All Stations
                      </button>
                      {DINE_IN_STATIONS.map(st => (
                        <button
                          key={st}
                          type="button"
                          className={`kds-soft-pill ${stationFilter === st ? 'active' : ''}`}
                          onClick={() => setStationFilter(st)}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                  </div>

                  {menuCategoryOptions.length > 0 && (
                    <div className="kds-stock-filters-row is-categories-row">
                      <div className="kds-soft-pills" aria-label="Menu Category Filter">
                        <button
                          type="button"
                          className={`kds-soft-pill ${effectiveStockCategory === 'all' ? 'active' : ''}`}
                          onClick={() => setStockCategoryFilter('all')}
                        >
                          All Categories ({stationScopedMenuRows.length})
                        </button>
                        {menuCategoryOptions.map(cat => (
                          <button
                            key={cat.name}
                            type="button"
                            className={`kds-soft-pill ${effectiveStockCategory === cat.name ? 'active' : ''}`}
                            onClick={() => setStockCategoryFilter(cat.name)}
                          >
                            <span>{cat.name} ({cat.total})</span>
                            {cat.outOfStock > 0 && (
                              <span
                                className="kds-cat-oos-dot"
                                title={`${cat.outOfStock} item(s) Out of Stock`}
                              />
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {!stockLoaded ? (
                  <div className="kds-stock-empty">Loading kitchen menu stock...</div>
                ) : filteredStockRows.length === 0 ? (
                  <div className="kds-stock-empty">
                    <div>
                      {stockStatusFilter === 'out_of_stock'
                        ? 'All dishes in this view are currently In Stock.'
                        : 'No matching dishes found.'}
                    </div>
                    {(stockSearch || stockStatusFilter !== 'all' || stationFilter !== 'all' || effectiveStockCategory !== 'all') && (
                      <button
                        type="button"
                        className="kds-empty-reset-btn"
                        onClick={() => {
                          setStockSearch('');
                          setStockStatusFilter('all');
                          setStationFilter('all');
                          setStockCategoryFilter('all');
                        }}
                      >
                        Show All Dishes
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="kds-stock-grid">
                    {filteredStockRows.map(row => {
                      const isBusy = togglingStockKey === row.rowKey;
                      return (
                        <div
                          key={row.rowKey}
                          className={`kds-stock-card ${row.isAvailable ? 'is-in' : 'is-out'}`}
                        >
                          <div className="kds-stock-card-left">
                            <KdsDishThumb imageUrl={row.image_url} alt={row.name} />
                            <div className="kds-stock-row-info">
                              <div className="kds-stock-dish-name">{row.name}</div>
                              <div className="kds-stock-meta-row">
                                <span className="kds-stock-meta-pill">{row.categoryName}</span>
                                <span className="kds-stock-meta-pill is-station">{row.kot_station}</span>
                                {row.channels ? (
                                  <div className="kds-stock-channel-chips">
                                    {row.channels.delivery && (
                                      <span className={`kds-stock-ch-chip ${row.channels.delivery.is_available ? 'on' : 'off'}`}>
                                        DEL
                                      </span>
                                    )}
                                    {row.channels.dine_in && (
                                      <span className={`kds-stock-ch-chip ${row.channels.dine_in.is_available ? 'on' : 'off'}`}>
                                        DIN
                                      </span>
                                    )}
                                    {row.channels.parcel && (
                                      <span className={`kds-stock-ch-chip ${row.channels.parcel.is_available ? 'on' : 'off'}`}>
                                        PRC
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className={`kds-stock-ch-chip ${row.isAvailable ? 'on' : 'off'}`}>
                                    {row.channel === 'delivery' ? 'DEL' : (row.channel === 'dine_in' ? 'DIN' : 'PRC')}
                                  </span>
                                )}
                                {!row.isAvailable && (
                                  <button
                                    type="button"
                                    className={`kds-stock-mode-pill ${row.stock_out_mode === 'today' ? 'is-today' : 'is-manual'}`}
                                    onClick={() => setStockOutModalState({ row, isModeSwitch: true })}
                                    title="Click to switch between auto-return tomorrow (1 AM IST) or stay off manually"
                                  >
                                    {row.stock_out_mode === 'today' ? 'Today • Back 1 AM' : 'Manual Off'}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={isBusy}
                            className={`kds-stock-switch ${row.isAvailable ? 'is-in' : 'is-out'}`}
                            onClick={() => handleToggleStockRow(row)}
                          >
                            {row.isAvailable ? 'IN STOCK' : 'OUT OF STOCK'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </section>
        ) : (shownDineIn.length === 0 && shownDelivery.length === 0 && shownParcel.length === 0 ? (
          <div className="kds-empty-tickets-card">
            <div className="kds-empty-icon-wrap">
              <CheckCircle2 size={36} />
            </div>
            <h2>
              {channelFilter === 'parcel' && parcelOrders.length === 0
                ? 'Parcel Counter — Ready (0 Tickets)'
                : (viewTab === 'active' ? 'Kitchen Clear — Zero Pending Tickets' : 'No Completed Tickets in This View')}
            </h2>
            <p>Incoming orders across Delivery, Dine-In, and Parcel appear here in real time.</p>
          </div>
        ) : (
        <main className="kds-grid">
          {/* 1. DINE-IN TICKET CARDS (SINGLE BOX PER TABLE, RE-TRIGGER ON ROUND ADD-ONS) */}
          {shownDineIn.map(card => {
            const timer = getTimerBand(card.createdAt, nowMs);
            const allRoundItems = card.rounds.flatMap(r => r.items || []);
            const readyCount = allRoundItems.filter(it => ['ready', 'served'].includes(it.item_status)).length;
            return (
              <article key={card.id} className={`kds-card is-dinein ${card.hasUnackCancelled ? 'is-cancel-alarm' : ''} ${card.retriggerRound > 0 ? 'is-retrigger' : ''}`}>
                <div className="kds-card-head">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '1.15rem' }}>TABLE {card.tableLabel}</strong>
                      <span className="kds-mode-tag">DINE-IN • PLATE</span>
                      {allRoundItems.length > 0 && (
                        <span className="kds-ticket-progress-chip">
                          {readyCount}/{allRoundItems.length} Ready
                        </span>
                      )}
                      {card.hasUnackCancelled && (
                        <span className="kds-cancel-hdr-badge">🚨 ITEM CANCELLED</span>
                      )}
                    </div>
                    {card.waiterName && <div style={{ fontSize: '0.76rem', opacity: 0.9, marginTop: 2 }}>Waiter: {card.waiterName}</div>}
                  </div>
                  <span className={`kds-timer ${timer.cls}`}>
                    <Clock size={12} style={{ display: 'inline', marginRight: 4 }} />{timer.label}
                  </span>
                </div>

                {card.retriggerRound > 1 && viewTab === 'active' && (
                  <div className="kds-retrigger-banner">
                    🔔 + NEW ITEMS (Round {card.retriggerRound})
                  </div>
                )}

                <div className="kds-card-body">
                  {card.unackCancelledItems.length > 0 && (
                    <div className="kds-cancelled-alert-block">
                      {card.unackCancelledItems.map(cit => (
                        <div key={cit.id} className="kds-cancelled-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <s className="kds-cancel-struck">{cit.qty}x {cit.item_name}</s>
                              <span className="kds-cancel-badge">CANCELLED</span>
                              {cit.was_preparing_on_cancel && (
                                <span className="kds-stop-cooking-tag">STOP COOKING</span>
                              )}
                            </div>
                            <div className="kds-cancel-meta">
                              {formatCancelledItemAttribution(cit)}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="kds-ack-cancel-btn"
                            onClick={() => handleAckCancelledItem(cit.id)}
                          >
                            ✓ Got It
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {card.rounds.map(round => (
                    <div key={round.roundNumber} className={`kds-round-block ${round.allReadyOrServed ? 'is-dimmed' : ''}`}>
                      <div className="kds-round-label">
                        Round {round.roundNumber} {round.allReadyOrServed ? '— ✅ Already Ready' : '— Active'}
                      </div>
                      {round.items.map(it => (
                        <div key={it.id} className="kds-item-row">
                          <div style={{ display: 'flex', alignItems: 'flex-start', minWidth: 0 }}>
                            <span className="kds-item-qty">{it.qty}</span>
                            <div>
                              <div className="kds-item-name">{it.item_name}</div>
                              <div className="kds-item-station">{it.kot_station}</div>
                              {it.notes && <div className="kds-item-note">Note: {it.notes}</div>}
                            </div>
                          </div>

                          <div>
                            {it.item_status === 'pending' && (
                              <button type="button" className="kds-act-btn is-prep" onClick={() => handleKotItemStatus(it.id, 'preparing', card.id)}>
                                ▶ Preparing
                              </button>
                            )}
                            {it.item_status === 'preparing' && (
                              <button type="button" className="kds-act-btn is-ready" onClick={() => handleKotItemStatus(it.id, 'ready', card.id)}>
                                ✓ Ready
                              </button>
                            )}
                            {it.item_status === 'ready' && (
                              <span className="kds-act-btn is-done">✅ Ready</span>
                            )}
                            {it.item_status === 'served' && (
                              <span className="kds-act-btn is-done">✅ Served</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ))}

                  {card.ackCancelledItems.length > 0 && (
                    <div className="kds-round-block is-dimmed">
                      <div className="kds-round-label">Cancelled History</div>
                      {card.ackCancelledItems.map(cit => (
                        <div key={cit.id} className="kds-item-row">
                          <div>
                            <s className="kds-ack-cancel-name">{cit.qty}x {cit.item_name}</s>
                            {cit.cancel_reason && (
                              <div className="kds-ack-cancel-reason">{formatCancelledItemAttribution(cit)}</div>
                            )}
                          </div>
                          <span className="kds-cancel-muted-pill">Cancelled</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            );
          })}

          {/* 2. DELIVERY TICKET CARDS (BLUE • PACK — ZERO PRICES) */}
          {shownDelivery.map(ord => {
            const timer = getTimerBand(ord.created_at, nowMs);
            const items = Array.isArray(ord.items) ? ord.items : [];
            const ordChecks = deliveryPackChecks[ord.id] || {};
            const packedCount = items.filter((_it, idx) => (ordChecks[idx] || (ord.status === 'cooking' ? 'preparing' : 'pending')) === 'ready').length;
            const allItemsPacked = items.length > 0 && packedCount === items.length;
            return (
              <article key={ord.id} className="kds-card is-delivery">
                <div className="kds-card-head">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '1.1rem' }}>DELIVERY #{String(ord.id).replace(/^#/, '').slice(-8)}</strong>
                      <span className="kds-mode-tag">PACK</span>
                      {items.length > 0 && (
                        <span className={`kds-ticket-progress-chip ${allItemsPacked ? 'is-complete' : ''}`}>
                          {packedCount}/{items.length} Packed
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '0.76rem', opacity: 0.9, marginTop: 2 }}>
                      {getShortCustomerName(ord.customer_name)}
                    </div>
                  </div>
                  <span className={`kds-timer ${timer.cls}`}>
                    <Clock size={12} style={{ display: 'inline', marginRight: 4 }} />{timer.label}
                  </span>
                </div>

                <div className="kds-card-body">
                  {items.length === 0 ? (
                    <div style={{ fontSize: '0.88rem', fontWeight: 700 }}>{ord.items_summary || 'Packed Delivery Items'}</div>
                  ) : items.map((it, idx) => {
                    const packState = ordChecks[idx] || (ord.status === 'cooking' ? 'preparing' : 'pending');
                    const noteParts = [it.portionLabel, it.spiceLevel || it.spice, it.sauce, it.instructions].filter(Boolean);
                    return (
                      <div key={idx} className="kds-item-row">
                        <div style={{ display: 'flex', alignItems: 'flex-start', minWidth: 0 }}>
                          <span className="kds-item-qty">{it.quantity || it.qty || 1}</span>
                          <div>
                            <div className="kds-item-name">{it.name}</div>
                            {noteParts.length > 0 && <div className="kds-item-note">{noteParts.join(' • ')}</div>}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`kds-act-btn ${packState === 'ready' ? 'is-ready' : 'is-prep'}`}
                          onClick={() => {
                            const nextPack = packState === 'pending' ? 'preparing' : (packState === 'preparing' ? 'ready' : 'preparing');
                            setDeliveryPackChecks(prev => ({ ...prev, [ord.id]: { ...prev[ord.id], [idx]: nextPack } }));
                          }}
                        >
                          {packState === 'ready' ? '✓ Packed' : (packState === 'preparing' ? '✓ Ready' : '▶ Pack')}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {viewTab === 'active' && (
                  <div className="kds-card-footer">
                    {ord.status === 'accepted' ? (
                      <button type="button" className="kds-bag-btn is-start" onClick={() => handleAdvanceDeliveryOrder(ord, 'cooking')}>
                        Start Preparing
                      </button>
                    ) : (
                      <button type="button" className={`kds-bag-btn is-dispatch ${allItemsPacked ? 'is-all-packed' : ''}`} onClick={() => handleAdvanceDeliveryOrder(ord, 'ready_for_pickup')}>
                        Mark Ready for Rider
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}

          {/* 3. PARCEL ADAPTER CARDS (AMBER • PACK — ZERO PRICES) */}
          {shownParcel.map(parcel => {
            const timer = getTimerBand(parcel.created_at, nowMs);
            const parcelCode = parcel.order_code || parcel.token || `PRC-${parcel.token_number || parcel.id}`;
            const pItems = Array.isArray(parcel.items) ? parcel.items : [];
            const pReadyCount = pItems.filter(it => (it.item_status || 'pending') === 'ready').length;
            return (
              <article key={parcel.id} className="kds-card is-parcel">
                <div className="kds-card-head">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '1.1rem' }}>PARCEL #{parcelCode}</strong>
                      <span className="kds-mode-tag">PACK</span>
                      {pItems.length > 0 && (
                        <span className={`kds-ticket-progress-chip ${pReadyCount === pItems.length ? 'is-complete' : ''}`}>
                          {pReadyCount}/{pItems.length} Ready
                        </span>
                      )}
                    </div>
                    {parcel.customer_name && (
                      <div style={{ fontSize: '0.76rem', opacity: 0.92, marginTop: 2 }}>
                        {getShortCustomerName(parcel.customer_name)}
                      </div>
                    )}
                  </div>
                  {parcel.created_at && (
                    <span className={`kds-timer ${timer.cls}`}>
                      <Clock size={12} style={{ display: 'inline', marginRight: 4 }} />{timer.label}
                    </span>
                  )}
                </div>
                <div className="kds-card-body">
                  {(parcel.items || []).map((it, idx) => {
                    const pStatus = it.item_status || 'pending';
                    return (
                      <div key={it.id || idx} className="kds-item-row">
                        <div style={{ display: 'flex', alignItems: 'flex-start', minWidth: 0 }}>
                          <span className="kds-item-qty">{it.qty || 1}</span>
                          <div>
                            <div className="kds-item-name">{it.item_name || it.name}</div>
                            {it.notes && <div className="kds-item-note">{it.notes}</div>}
                          </div>
                        </div>
                        {pStatus === 'pending' && (
                          <button type="button" className="kds-act-btn is-prep" onClick={() => handleParcelItemStatus(parcel.id, idx, 'preparing')}>
                            ▶ Preparing
                          </button>
                        )}
                        {pStatus === 'preparing' && (
                          <button type="button" className="kds-act-btn is-ready" onClick={() => handleParcelItemStatus(parcel.id, idx, 'ready')}>
                            ✓ Ready
                          </button>
                        )}
                        {pStatus === 'ready' && (
                          <span className="kds-done-pill">✓ Ready</span>
                        )}
                      </div>
                    );
                  })}
                </div>
                {viewTab === 'active' && (
                  <div className="kds-card-footer">
                    <div className="kds-parcel-footer-row">
                      {parcel.status === 'pending' ? (
                        <button type="button" className="kds-bag-btn is-start" onClick={() => handleAdvanceParcelStatus(parcel, 'preparing')}>
                          ▶ Start Preparing
                        </button>
                      ) : (
                        <button type="button" className="kds-bag-btn is-ready-green" onClick={() => handleAdvanceParcelStatus(parcel, 'ready')}>
                          ✓ Mark Ready
                        </button>
                      )}
                      <button type="button" className="kds-reject-outline-btn" onClick={() => openRejectParcelModal(parcel)}>
                        ✕ Reject (Out of Stock)
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </main>
      ))}
      </div>

      {/* 1-STEP CONFIRM MARK ALL BACK IN STOCK DIALOG */}
      {confirmMarkAllOpen && (
        <div className="kds-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="kds-restore-stock-title">
          <div className="kds-modal-card">
            <div>
              <h3 id="kds-restore-stock-title" className="kds-modal-title is-emerald">
                Mark All Back In Stock?
              </h3>
              <p className="kds-modal-desc">
                This will immediately restore all currently paused items in{' '}
                <strong>
                  {stockChannelScope === 'all'
                    ? 'All Menus (Delivery, Dine-In & Parcel)'
                    : (stockChannelScope === 'delivery' ? 'Delivery' : (stockChannelScope === 'dine_in' ? 'Dine-In' : 'Parcel'))}
                </strong>{' '}
                to IN STOCK across active tablets and portals.
              </p>
            </div>
            <div className="kds-modal-actions">
              <button
                type="button"
                className="kds-act-btn is-modal-cancel"
                onClick={() => setConfirmMarkAllOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="kds-act-btn is-modal-emerald"
                disabled={isMarkingAllInStock}
                onClick={handleConfirmMarkAllInStock}
              >
                {isMarkingAllInStock ? 'Restoring...' : 'Confirm All In Stock'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 1-TAP LINKED-DISH CASCADE MODAL WHEN INGREDIENT IS OUT OF STOCK */}
      {linkedDishCascadeModal && (
        <div className="kds-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="kds-cascade-title">
          <div className="kds-modal-card">
            <div>
              <h3 id="kds-cascade-title" className="kds-modal-title is-danger">
                {linkedDishCascadeModal.item.name} is Out of Stock — Also pause linked dishes on Menu Stock?
              </h3>
              <p className="kds-modal-desc">
                Admin has already been alerted. Select any linked dishes below to pause across Delivery, Dine-In &amp; Parcel menus.
              </p>
            </div>

            <div className="kds-modal-items-list">
              {(linkedDishCascadeModal.item.linked_dish_names || []).map(dishName => {
                const checked = linkedDishCascadeModal.selectedDishNames.includes(dishName);
                return (
                  <label key={dishName} className="kds-modal-item-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => setLinkedDishCascadeModal(prev => {
                        if (!prev) return prev;
                        const next = prev.selectedDishNames.includes(dishName)
                          ? prev.selectedDishNames.filter(d => d !== dishName)
                          : [...prev.selectedDishNames, dishName];
                        return { ...prev, selectedDishNames: next };
                      })}
                    />
                    <span>{dishName}</span>
                  </label>
                );
              })}
            </div>

            <div className="kds-modal-actions">
              <button
                type="button"
                className="kds-act-btn is-modal-cancel"
                onClick={() => setLinkedDishCascadeModal(null)}
              >
                No, Only Alert Admin
              </button>
              <button
                type="button"
                className="kds-act-btn is-modal-danger"
                disabled={isSubmittingCascade || linkedDishCascadeModal.selectedDishNames.length === 0}
                onClick={handleConfirmLinkedDishCascade}
              >
                {isSubmittingCascade ? 'Pausing Dishes...' : 'Pause Linked Dishes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MARK OUT OF STOCK: TODAY (AUTO-RETURN 1 AM IST) VS MANUAL */}
      {stockOutModalState && (
        <div
          className="kds-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="kds-stock-mode-title"
          onClick={() => setStockOutModalState(null)}
        >
          <div className="kds-modal-card kds-stock-mode-modal" onClick={(e) => e.stopPropagation()}>
            <div>
              <h3 id="kds-stock-mode-title" className="kds-modal-title">
                {stockOutModalState.isModeSwitch ? 'Change Restock Mode' : 'Mark Out of Stock'}
              </h3>
              <p className="kds-modal-desc">
                Choose when <strong>{stockOutModalState.row.name}</strong> should come back
                {stockOutModalState.row.syncAllChannels ? ' across all menus' : ''}.
              </p>
            </div>

            <div className="kds-stock-mode-options">
              <button
                type="button"
                className={`kds-stock-mode-option is-today ${stockOutModalState.row.stock_out_mode === 'today' ? 'is-selected' : ''}`}
                onClick={() => handleToggleStockRow(stockOutModalState.row, 'today')}
              >
                <span className="kds-stock-mode-opt-icon"><Clock size={18} /></span>
                <span className="kds-stock-mode-opt-copy">
                  <strong>Out for Today</strong>
                  <span>Auto-returns tomorrow at 1:00 AM IST</span>
                </span>
              </button>

              <button
                type="button"
                className={`kds-stock-mode-option is-manual ${stockOutModalState.row.stock_out_mode === 'manual' ? 'is-selected' : ''}`}
                onClick={() => handleToggleStockRow(stockOutModalState.row, 'manual')}
              >
                <span className="kds-stock-mode-opt-icon"><Lock size={18} /></span>
                <span className="kds-stock-mode-opt-copy">
                  <strong>Keep Off (Manual)</strong>
                  <span>Stays off until you mark it In Stock</span>
                </span>
              </button>
            </div>

            <div className="kds-modal-actions">
              <button
                type="button"
                className="kds-act-btn is-modal-cancel"
                onClick={() => setStockOutModalState(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OUT-OF-STOCK PARCEL REJECTION MODAL */}
      {rejectModalParcel && (
        <div className="kds-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="kds-reject-title">
          <div className="kds-modal-card">
            <div>
              <h3 id="kds-reject-title" className="kds-modal-title is-danger">
                Reject PARCEL #{rejectModalParcel.order_code || rejectModalParcel.token}
              </h3>
              <p className="kds-modal-desc">
                Select the unavailable dish(es) so the Walk-In Parcel counter is alerted immediately.
              </p>
            </div>

            <div className="kds-modal-items-list">
              {(rejectModalParcel.items || []).map((it, idx) => {
                const key = String(it.id || idx);
                const checked = rejectSelectedItemKeys.includes(key);
                return (
                  <label key={key} className="kds-modal-item-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => setRejectSelectedItemKeys(prev => (
                        prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
                      ))}
                    />
                    <span>{it.qty || 1}x {it.item_name || it.name}</span>
                  </label>
                );
              })}
            </div>

            <div className="kds-reason-chips">
              {['Item Out of Stock', 'Ingredients Finished', 'Kitchen Overloaded'].map(chip => (
                <button
                  key={chip}
                  type="button"
                  className={`kds-reason-chip ${rejectReasonChip === chip ? 'active' : ''}`}
                  onClick={() => setRejectReasonChip(chip)}
                >
                  {chip}
                </button>
              ))}
            </div>

            <input
              type="text"
              value={rejectCustomNote}
              onChange={(e) => setRejectCustomNote(e.target.value)}
              placeholder="Optional note for counter..."
              maxLength={120}
              className="kds-modal-input"
            />

            <label className="kds-modal-check-row">
              <input
                type="checkbox"
                checked={rejectMarkUnavailable}
                onChange={(e) => setRejectMarkUnavailable(e.target.checked)}
              />
              Mark selected item(s) Out of Stock on Parcel Menu
            </label>

            <div className="kds-modal-actions">
              <button
                type="button"
                className="kds-act-btn is-modal-cancel"
                onClick={() => setRejectModalParcel(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="kds-act-btn is-modal-danger"
                disabled={isSubmittingReject}
                onClick={handleConfirmRejectParcel}
              >
                {isSubmittingReject ? 'Rejecting...' : 'Confirm Reject'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
