import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Check,
  Crosshair,
  Home,
  Loader2,
  Map as MapIcon,
  MapPin,
  Navigation,
  Phone,
  Satellite,
  Search,
  User,
  X,
} from 'lucide-react';
import {
  RESTAURANT_ANCHOR,
  composeFullAddress,
  computeRoadDistanceKm,
  fetchLiveRoadRoute,
  olaAutocomplete,
  olaReverseGeocode,
} from '../services/dataService';
import { useModalScrollLock } from '../utils/scrollLock';

const TAG_OPTIONS = [
  { id: 'Home', label: 'House', Icon: Home },
  { id: 'Work', label: 'Office', Icon: Briefcase },
  { id: 'Other', label: 'Other', Icon: Navigation },
];

function createDeliveryPinIcon() {
  return L.divIcon({
    className: 'smm-pin-wrap',
    html: `
      <div style="position:relative;width:40px;height:46px;display:flex;align-items:center;justify-content:center;">
        <div class="smm-pin-pulse" style="position:absolute;bottom:2px;width:16px;height:7px;border-radius:9999px;background:rgba(52,19,32,0.34);"></div>
        <div class="smm-pin-bounce" style="width:30px;height:30px;background:#E88C7E;border:3px solid #FFFFFF;border-radius:50% 50% 50% 0;transform:rotate(-45deg);box-shadow:0 6px 16px rgba(52,19,32,0.42);display:flex;align-items:center;justify-content:center;margin-bottom:6px;">
          <div style="width:9px;height:9px;background:#341320;border-radius:50%;transform:rotate(45deg);"></div>
        </div>
      </div>
    `,
    iconSize: [40, 46],
    iconAnchor: [20, 40],
  });
}

function createStoreAnchorIcon(label = 'SMM Kitchen') {
  const safeLabel = String(label || 'SMM Kitchen').replace(/[<>&"']/g, '').trim() || 'SMM Kitchen';
  return L.divIcon({
    className: 'smm-store-pin',
    html: `<div style="background:#341320;color:#FDE68A;padding:3px 9px;border-radius:9999px;font-size:10px;font-weight:800;border:2px solid #FFFFFF;box-shadow:0 4px 12px rgba(0,0,0,0.35);white-space:nowrap;">${safeLabel}</div>`,
    iconSize: [110, 24],
    iconAnchor: [55, 12],
  });
}

function stripLeadingStreetFromLocality(localityText, streetText) {
  const loc = String(localityText || '').trim();
  const street = String(streetText || '').trim();
  if (!loc) return 'Ramanagara';
  if (!street) return loc;
  const lowerLoc = loc.toLowerCase();
  const lowerStreet = street.toLowerCase();
  if (lowerLoc.startsWith(`${lowerStreet},`)) {
    return loc.slice(street.length + 1).trim() || loc;
  }
  return loc;
}

export function AddressPickerModal({
  open,
  initialAddress = null,
  storeLat = RESTAURANT_ANCHOR.lat,
  storeLng = RESTAURANT_ANCHOR.lng,
  radiusKm = 7,
  originLabel = '',
  defaultName = '',
  defaultPhone = '',
  hasExistingAddresses = false,
  onSave,
  onClose,
  onNotify,
}) {
  const anchorLat = Number.isFinite(Number(storeLat)) ? Number(storeLat) : RESTAURANT_ANCHOR.lat;
  const anchorLng = Number.isFinite(Number(storeLng)) ? Number(storeLng) : RESTAURANT_ANCHOR.lng;
  const maxRadiusKm = Math.max(1, Number(radiusKm) || 7);
  const cleanOriginLabel = String(originLabel || '').trim();
  const anchorBadgeLabel = cleanOriginLabel || 'SMM Kitchen';
  const anchorTextLabel = cleanOriginLabel || 'SMM Taj Kitchen';

  const [step, setStep] = useState('map'); // 'map' | 'details'
  const [layerType, setLayerType] = useState('street'); // 'street' | 'satellite'

  const [hasPinned, setHasPinned] = useState(false);
  const [coords, setCoords] = useState({ lat: anchorLat, lng: anchorLng });
  const [resolvingAddress, setResolvingAddress] = useState(false);
  const [detectedMeta, setDetectedMeta] = useState({
    area: 'Ramanagara',
    city: 'Ramanagara',
    pincode: '',
    fullText: '',
  });

  // Search state
  const [searchInput, setSearchInput] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);

  // GPS engine state
  const [gpsStatus, setGpsStatus] = useState('idle'); // 'idle' | 'detecting' | 'refining' | 'refined'
  const [gpsAccuracy, setGpsAccuracy] = useState(null);
  const [gpsPulse, setGpsPulse] = useState(false);
  const [mapHelperText, setMapHelperText] = useState('Drag pin or tap map to set doorstep');
  const [mapAlert, setMapAlert] = useState('');

  // Step 2 Form state
  const [tag, setTag] = useState('Home');
  const [street, setStreet] = useState('');
  const [instructions, setInstructions] = useState('');
  const [receiverName, setReceiverName] = useState('');
  const [receiverPhone, setReceiverPhone] = useState('');
  const [isDefault, setIsDefault] = useState(true);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // Refs for Leaflet & timers
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const streetLayerRef = useRef(null);
  const satLayerRef = useRef(null);
  const radiusCircleRef = useRef(null);
  const accuracyCircleRef = useRef(null);
  const reverseTimerRef = useRef(null);
  const reverseAbortRef = useRef(null);
  const reverseSeqRef = useRef(0);
  const gpsWatchIdRef = useRef(null);
  const gpsTimeoutRef = useRef(null);
  const bestGpsRef = useRef({ accuracy: Infinity, pos: null });
  const searchBoxRef = useRef(null);
  const streetInputRef = useRef(null);
  const nameInputRef = useRef(null);
  const phoneInputRef = useRef(null);

  const stopGpsWatch = useCallback(() => {
    if (gpsWatchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      } catch {}
      gpsWatchIdRef.current = null;
    }
    if (gpsTimeoutRef.current) {
      clearTimeout(gpsTimeoutRef.current);
      gpsTimeoutRef.current = null;
    }
  }, []);

  const clearReverseTimer = useCallback(() => {
    if (reverseTimerRef.current) {
      clearTimeout(reverseTimerRef.current);
      reverseTimerRef.current = null;
    }
    if (reverseAbortRef.current) {
      try {
        reverseAbortRef.current.abort();
      } catch {}
      reverseAbortRef.current = null;
    }
  }, []);

  const triggerReverseGeocode = useCallback(
    (lat, lng) => {
      clearReverseTimer();
      const seq = ++reverseSeqRef.current;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      reverseAbortRef.current = controller;
      setResolvingAddress(true);

      reverseTimerRef.current = setTimeout(async () => {
        try {
          const rev = await olaReverseGeocode(lat, lng, { signal: controller?.signal });
          if (seq !== reverseSeqRef.current) return;
          setDetectedMeta({
            area: String(rev?.area || rev?.name || 'Ramanagara').trim() || 'Ramanagara',
            city: String(rev?.city || 'Ramanagara').trim() || 'Ramanagara',
            pincode: String(rev?.pincode || '').trim(),
            fullText:
              String(rev?.formattedAddress || '').trim() ||
              `Pinned Doorstep (${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)})`,
          });
        } catch (err) {
          if (err?.name === 'AbortError') return;
          if (seq !== reverseSeqRef.current) return;
          setDetectedMeta({
            area: 'Ramanagara',
            city: 'Ramanagara',
            pincode: '',
            fullText: `Pinned Doorstep (${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)})`,
          });
        } finally {
          if (seq === reverseSeqRef.current) {
            setResolvingAddress(false);
          }
        }
      }, 320);
    },
    [clearReverseTimer]
  );

  const updateAccuracyCircle = useCallback((lat, lng, accuracyMeters) => {
    const map = mapRef.current;
    if (!map) return;
    const radius = Math.max(Number(accuracyMeters) || 15, 6);
    if (!accuracyCircleRef.current) {
      accuracyCircleRef.current = L.circle([lat, lng], {
        radius,
        color: '#E88C7E',
        weight: 1.5,
        opacity: 0.85,
        fillColor: '#E88C7E',
        fillOpacity: 0.14,
        dashArray: '4, 4',
      }).addTo(map);
    } else {
      accuracyCircleRef.current.setLatLng([lat, lng]);
      accuracyCircleRef.current.setRadius(radius);
    }
  }, []);

  const applyPinnedCoords = useCallback(
    (lat, lng, { shouldReverse = true, updateAccuracy = false } = {}) => {
      const cleanLat = Number(Number(lat).toFixed(6));
      const cleanLng = Number(Number(lng).toFixed(6));
      if (!Number.isFinite(cleanLat) || !Number.isFinite(cleanLng)) return;

      setHasPinned(true);
      setCoords({ lat: cleanLat, lng: cleanLng });
      setMapAlert('');

      if (markerRef.current) {
        markerRef.current.setLatLng([cleanLat, cleanLng]);
      }
      if (updateAccuracy && accuracyCircleRef.current) {
        accuracyCircleRef.current.setLatLng([cleanLat, cleanLng]);
        accuracyCircleRef.current.setRadius(8);
      }
      if (shouldReverse) {
        triggerReverseGeocode(cleanLat, cleanLng);
      }
    },
    [triggerReverseGeocode]
  );

  const [liveRouteVersion, setLiveRouteVersion] = useState(0);

  useEffect(() => {
    if (!open || !hasPinned) return undefined;
    let active = true;
    fetchLiveRoadRoute(anchorLat, anchorLng, coords.lat, coords.lng)
      .then((route) => {
        if (active && route && route.source === 'osrm_live_road') {
          setLiveRouteVersion((v) => v + 1);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, hasPinned, anchorLat, anchorLng, coords.lat, coords.lng]);

  const roadDistanceKm = useMemo(() => {
    if (!hasPinned) return null;
    void liveRouteVersion;
    return computeRoadDistanceKm(anchorLat, anchorLng, coords.lat, coords.lng);
  }, [hasPinned, anchorLat, anchorLng, coords.lat, coords.lng, liveRouteVersion]);

  const isOutOfZone = hasPinned && roadDistanceKm !== null && roadDistanceKm > maxRadiusKm;

  // Initialize / reset modal state whenever modal opens
  useEffect(() => {
    if (!open) return undefined;

    const existing = initialAddress || null;
    const exLat = Number(existing?.lat);
    const exLng = Number(existing?.lng);
    const exHasPin =
      Boolean(existing) &&
      Number.isFinite(exLat) &&
      Number.isFinite(exLng) &&
      (exLat !== 0 || exLng !== 0);

    const startLat = exHasPin ? exLat : anchorLat;
    const startLng = exHasPin ? exLng : anchorLng;

    setStep('map');
    setLayerType('street');
    setHasPinned(exHasPin);
    setCoords({ lat: startLat, lng: startLng });
    setResolvingAddress(false);

    const streetSeed = String(existing?.houseNo || existing?.street || '').trim();
    const cleanedExistingLocality = stripLeadingStreetFromLocality(
      existing?.address || existing?.landmark || existing?.area || '',
      streetSeed
    );

    setDetectedMeta(
      exHasPin
        ? {
            area: String(existing?.area || existing?.landmark || 'Ramanagara').split(',')[0].trim() || 'Ramanagara',
            city: String(existing?.city || 'Ramanagara').trim() || 'Ramanagara',
            pincode: String(existing?.pincode || '').trim(),
            fullText: cleanedExistingLocality || `Pinned Doorstep (${startLat.toFixed(5)}, ${startLng.toFixed(5)})`,
          }
        : {
            area: 'Ramanagara',
            city: 'Ramanagara',
            pincode: '',
            fullText: '',
          }
    );

    setSearchInput('');
    setSearchResults([]);
    setShowSuggestions(false);
    setGpsStatus(exHasPin ? 'refined' : 'idle');
    setGpsAccuracy(null);
    setGpsPulse(false);
    setMapHelperText('Drag pin or tap map to set doorstep');
    setMapAlert('');

    const rawTag = String(existing?.tag || existing?.label || 'Home');
    setTag(['Home', 'Work', 'Other'].includes(rawTag) ? rawTag : 'Home');
    setStreet(streetSeed === 'Pinned Doorstep' ? '' : streetSeed);
    setInstructions(String(existing?.instructions || '').trim());
    setReceiverName(
      String(existing?.name || (defaultName && defaultName !== 'Guest' ? defaultName : '')).trim()
    );
    setReceiverPhone(
      String(existing?.phone || defaultPhone || '')
        .replace(/\D/g, '')
        .slice(-10)
    );
    setIsDefault(existing ? Boolean(existing.isDefault) : !hasExistingAddresses);
    setFormError('');
    setSaving(false);

    return undefined;
  }, [open, initialAddress, anchorLat, anchorLng, defaultName, defaultPhone, hasExistingAddresses]);

  // Centralized body/root scroll lock + Escape key handling
  useModalScrollLock(open);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (step === 'details') {
          setStep('map');
        } else {
          onClose?.();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, step, onClose]);

  // Mount & clean up Leaflet map instance when modal opens/closes
  useEffect(() => {
    if (!open) {
      stopGpsWatch();
      clearReverseTimer();
      if (mapRef.current) {
        try {
          mapRef.current.remove();
        } catch {}
        mapRef.current = null;
        markerRef.current = null;
        streetLayerRef.current = null;
        satLayerRef.current = null;
        radiusCircleRef.current = null;
        accuracyCircleRef.current = null;
      }
      return undefined;
    }

    const container = mapContainerRef.current;
    if (!container || mapRef.current) return undefined;

    const existing = initialAddress || null;
    const exLat = Number(existing?.lat);
    const exLng = Number(existing?.lng);
    const exHasPin =
      Boolean(existing) &&
      Number.isFinite(exLat) &&
      Number.isFinite(exLng) &&
      (exLat !== 0 || exLng !== 0);

    const initLat = exHasPin ? exLat : anchorLat;
    const initLng = exHasPin ? exLng : anchorLng;

    const map = L.map(container, {
      center: [initLat, initLng],
      zoom: exHasPin ? 17 : 16,
      zoomControl: true,
      attributionControl: false,
    });

    const streetLayer = L.tileLayer('https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}&hl=en&gl=IN', {
      subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
      maxZoom: 20,
      maxNativeZoom: 19,
      keepBuffer: 6,
    });
    streetLayer.on('tileerror', (err) => {
      if (err.tile && !err.tile.dataset.retried && err.coords) {
        err.tile.dataset.retried = 'true';
        const { x, y, z } = err.coords;
        err.tile.src = `/api/ola-maps?action=tile&z=${z}&x=${x}&y=${y}`;
      }
    });

    const satLayer = L.tileLayer('https://{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}&hl=en&gl=IN', {
      subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
      maxZoom: 20,
      maxNativeZoom: 19,
      keepBuffer: 4,
    });

    streetLayer.addTo(map);
    streetLayerRef.current = streetLayer;
    satLayerRef.current = satLayer;

    L.marker([anchorLat, anchorLng], {
      icon: createStoreAnchorIcon(anchorBadgeLabel),
      interactive: false,
    }).addTo(map);

    radiusCircleRef.current = L.circle([anchorLat, anchorLng], {
      radius: maxRadiusKm * 1000,
      color: '#112A25',
      weight: 1.5,
      opacity: 0.45,
      fillColor: '#E88C7E',
      fillOpacity: 0.06,
      dashArray: '6, 6',
    }).addTo(map);

    const marker = L.marker([initLat, initLng], {
      draggable: true,
      icon: createDeliveryPinIcon(),
    }).addTo(map);

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      setGpsStatus((prev) => (prev === 'idle' ? 'refined' : prev));
      setMapHelperText('Drag pin or tap map to adjust your exact doorstep');
      applyPinnedCoords(pos.lat, pos.lng, { shouldReverse: true, updateAccuracy: true });
    });

    map.on('click', (ev) => {
      setGpsStatus((prev) => (prev === 'idle' ? 'refined' : prev));
      setMapHelperText('Drag pin or tap map to adjust your exact doorstep');
      applyPinnedCoords(ev.latlng.lat, ev.latlng.lng, { shouldReverse: true, updateAccuracy: true });
    });

    // Panning map canvas keeps pin centered on target doorstep
    map.on('dragend', () => {
      const center = map.getCenter();
      const markerPos = marker.getLatLng();
      const delta = Math.abs(center.lat - markerPos.lat) + Math.abs(center.lng - markerPos.lng);
      if (delta > 0.00005) {
        setGpsStatus((prev) => (prev === 'idle' ? 'refined' : prev));
        setMapHelperText('Drag pin or tap map to adjust your exact doorstep');
        applyPinnedCoords(center.lat, center.lng, { shouldReverse: true, updateAccuracy: true });
      }
    });

    mapRef.current = map;
    markerRef.current = marker;

    const t1 = setTimeout(() => {
      try {
        map.invalidateSize();
      } catch {}
    }, 120);
    const t2 = setTimeout(() => {
      try {
        map.invalidateSize();
        map.setView([initLat, initLng], exHasPin ? 17 : 16);
      } catch {}
    }, 320);

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      stopGpsWatch();
      clearReverseTimer();
      try {
        map.remove();
      } catch {}
      mapRef.current = null;
      markerRef.current = null;
      streetLayerRef.current = null;
      satLayerRef.current = null;
      radiusCircleRef.current = null;
      accuracyCircleRef.current = null;
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh map size when switching back from details to map
  useEffect(() => {
    if (open && step === 'map' && mapRef.current) {
      const timer = setTimeout(() => {
        try {
          mapRef.current?.invalidateSize();
        } catch {}
      }, 90);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [open, step]);

  // Switch Street vs Satellite HD tile layer
  const handleSwitchLayer = (nextLayer) => {
    setLayerType(nextLayer);
    const map = mapRef.current;
    const streetLayer = streetLayerRef.current;
    const satLayer = satLayerRef.current;
    if (!map || !streetLayer || !satLayer) return;

    if (nextLayer === 'satellite') {
      if (map.hasLayer(streetLayer)) map.removeLayer(streetLayer);
      if (!map.hasLayer(satLayer)) satLayer.addTo(map);
    } else {
      if (map.hasLayer(satLayer)) map.removeLayer(satLayer);
      if (!map.hasLayer(streetLayer)) streetLayer.addTo(map);
    }
  };

  // Debounced live address search (Ola Maps + Photon fallback)
  useEffect(() => {
    if (!open || step !== 'map') return undefined;
    const query = searchInput.trim();
    if (query.length < 2) {
      setSearchResults([]);
      setSearchLoading(false);
      return undefined;
    }
    let active = true;
    setSearchLoading(true);
    const timer = setTimeout(async () => {
      try {
        const list = await olaAutocomplete(query, { lat: anchorLat, lng: anchorLng });
        if (active) {
          setSearchResults(list.slice(0, 5));
          setShowSuggestions(true);
        }
      } catch {
        if (active) {
          setSearchResults([]);
        }
      } finally {
        if (active) setSearchLoading(false);
      }
    }, 280);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchInput, open, step, anchorLat, anchorLng]);

  // Close search dropdown on outside click
  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const handleSelectSuggestion = (item) => {
    const lat = Number(item?.geometry?.location?.lat);
    const lng = Number(item?.geometry?.location?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    setSearchInput(item.title || item.description || '');
    setShowSuggestions(false);
    setGpsStatus('refined');
    setMapHelperText('Pin dropped! Drag pin slightly to adjust doorstep');

    if (mapRef.current) {
      mapRef.current.flyTo([lat, lng], 17, { duration: 1.0 });
    }
    applyPinnedCoords(lat, lng, { shouldReverse: true, updateAccuracy: true });
  };

  // Progressive 2-pass GPS engine (matches Savera Paradise)
  const handleDetectGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      onNotify?.('Location access is not supported in this browser.');
      setMapAlert('GPS is unavailable here. Search your area above or tap the map.');
      return;
    }
    if (gpsStatus === 'detecting' && gpsWatchIdRef.current !== null) {
      return;
    }

    stopGpsWatch();
    bestGpsRef.current = { accuracy: Infinity, pos: null };
    setGpsPulse(false);
    setGpsStatus('detecting');
    setMapAlert('');
    setMapHelperText('Locking GPS satellites & Wi-Fi...');

    const applyGpsFix = (pos, isFinal = false) => {
      const userLat = pos.coords.latitude;
      const userLng = pos.coords.longitude;
      const accuracy = Math.round(pos.coords.accuracy || 100);
      const distKm = computeRoadDistanceKm(anchorLat, anchorLng, userLat, userLng);
      const isRoughNetworkIp =
        accuracy > 3000 || (distKm !== null && distKm > 25 && accuracy > 500);

      if (isRoughNetworkIp) {
        stopGpsWatch();
        setGpsStatus('idle');
        setGpsAccuracy(null);
        setMapHelperText('Drag map pin or use search bar above for Ramanagara');
        setMapAlert(
          `Approximate network location detected (~${Math.round(distKm || 50)} km away). Please search or tap your street on the map.`
        );
        if (mapRef.current) {
          mapRef.current.setView([anchorLat, anchorLng], 16);
          if (markerRef.current) markerRef.current.setLatLng([anchorLat, anchorLng]);
        }
        return;
      }

      if (mapRef.current) {
        mapRef.current.flyTo([userLat, userLng], 18, { duration: 0.75 });
        mapRef.current.invalidateSize();
      }
      applyPinnedCoords(userLat, userLng, { shouldReverse: true, updateAccuracy: false });
      updateAccuracyCircle(userLat, userLng, accuracy);
      setGpsAccuracy(accuracy);

      if (isFinal) {
        setGpsStatus('refined');
        setMapHelperText('Drag pin or tap map to place directly on your gate');
      } else {
        setGpsStatus('refining');
      }
    };

    // Pass 1: Fast cached fix
    try {
      navigator.geolocation.getCurrentPosition(
        (cachedPos) => {
          const acc = Math.round(cachedPos.coords.accuracy || 100);
          const dist = computeRoadDistanceKm(
            anchorLat,
            anchorLng,
            cachedPos.coords.latitude,
            cachedPos.coords.longitude
          );
          const isRough = acc > 3000 || (dist !== null && dist > 25 && acc > 500);
          if (!isRough && (!bestGpsRef.current.pos || acc < bestGpsRef.current.accuracy)) {
            bestGpsRef.current = { accuracy: acc, pos: cachedPos };
            applyGpsFix(cachedPos, false);
          }
        },
        () => {},
        { enableHighAccuracy: false, timeout: 2500, maximumAge: 120000 }
      );
    } catch {}

    // Pass 2: High-accuracy GNSS watch
    gpsWatchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const acc = Math.round(pos.coords.accuracy || 100);
        if (acc <= bestGpsRef.current.accuracy || !bestGpsRef.current.pos) {
          bestGpsRef.current = { accuracy: acc, pos };
          applyGpsFix(pos, false);
        }
        if (acc <= 15) {
          stopGpsWatch();
          applyGpsFix(pos, true);
          onNotify?.(`Doorstep locked within ±${acc}m`);
        }
      },
      (err) => {
        if (bestGpsRef.current.pos) {
          applyGpsFix(bestGpsRef.current.pos, true);
          return;
        }
        stopGpsWatch();
        setGpsStatus('idle');
        setGpsAccuracy(null);
        if (err?.code === 1) {
          setMapAlert('Location permission denied. Allow location or search / tap the map.');
          setMapHelperText('Allow location in browser or search your street above');
        } else if (err?.code === 2) {
          setMapAlert('Device GPS is turned off. Turn on Location or search your street above.');
          setMapHelperText('Turn on GPS or tap map / search your street above');
        } else {
          setMapAlert('Could not lock GPS in time. Search your area or tap directly on the map.');
          setMapHelperText('Search your area above or tap the map to drop your pin');
        }
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );

    gpsTimeoutRef.current = setTimeout(() => {
      stopGpsWatch();
      if (bestGpsRef.current.pos) {
        applyGpsFix(bestGpsRef.current.pos, true);
        onNotify?.(`Doorstep located (±${bestGpsRef.current.accuracy}m)`);
      } else {
        setGpsStatus('idle');
        setMapHelperText('Search your street above or tap map to drop pin');
      }
    }, 9500);
  };

  const handleConfirmPinAndProceed = () => {
    if (!hasPinned) {
      setGpsPulse(true);
      setTimeout(() => setGpsPulse(false), 1200);
      setMapAlert('Tap "Current location", search an area, or drag the map pin to your doorstep first.');
      onNotify?.('Pin your doorstep on the map first');
      return;
    }

    if (isOutOfZone) {
      setMapAlert(
        `This pin is ${roadDistanceKm} km away, exceeding our ${maxRadiusKm} km delivery radius. Please pin closer.`
      );
      onNotify?.(`Outside ${maxRadiusKm} km delivery radius`);
      return;
    }

    setMapAlert('');
    setFormError('');
    setStep('details');
    if (!street.trim()) {
      setTimeout(() => streetInputRef.current?.focus(), 140);
    }
  };

  const handleSubmitForm = async (e) => {
    e.preventDefault();
    if (saving) return;
    setFormError('');

    const streetClean = street.trim();
    if (!streetClean) {
      setFormError('Please enter your House / Flat No., Building or Street name.');
      streetInputRef.current?.focus();
      return;
    }

    const nameClean = receiverName.trim();
    if (nameClean.length < 2) {
      setFormError('Please enter receiver name (at least 2 characters).');
      nameInputRef.current?.focus();
      return;
    }

    const phoneDigits = receiverPhone.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(phoneDigits)) {
      setFormError('Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
      phoneInputRef.current?.focus();
      return;
    }

    if (isOutOfZone) {
      setFormError(`Selected location is ${roadDistanceKm} km away (max ${maxRadiusKm} km).`);
      return;
    }

    const localityLine = (detectedMeta.fullText || `${detectedMeta.area}, ${detectedMeta.city}`).trim();
    const finalFullAddress = composeFullAddress({
      houseNo: streetClean,
      area: detectedMeta.area,
      city: detectedMeta.city,
      pincode: detectedMeta.pincode,
      fullText: localityLine,
    });

    setSaving(true);
    try {
      await onSave?.({
        id: initialAddress?.id,
        label: tag,
        tag,
        houseNo: streetClean,
        street: streetClean,
        area: detectedMeta.area || 'Ramanagara',
        landmark: localityLine,
        city: detectedMeta.city || 'Ramanagara',
        pincode: detectedMeta.pincode || '',
        instructions: instructions.trim(),
        address: finalFullAddress,
        fullText: finalFullAddress,
        name: nameClean,
        phone: phoneDigits,
        lat: coords.lat,
        lng: coords.lng,
        storeLat: anchorLat,
        storeLng: anchorLng,
        distanceKm: roadDistanceKm,
        isDefault,
      });
      onClose?.();
    } catch (err) {
      setFormError(err?.message || 'Could not save address. Please retry.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const areaHeadline =
    !hasPinned
      ? 'Pin your location'
      : resolvingAddress
      ? 'Detecting area...'
      : String(detectedMeta.area || 'Pinned Area').split(',')[0].trim() || 'Pinned Area';

  const localityPreview =
    !hasPinned
      ? 'Tap the map, search an area, or use GPS to set your delivery doorstep'
      : resolvingAddress
      ? 'Resolving street & locality...'
      : detectedMeta.fullText || `Pinned Doorstep (${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)})`;

  const modalNode = (
    <div
      data-scroll-lock-overlay="open"
      className="taj-modal-backdrop fixed inset-0 z-[80] bg-[#180B10]/62 backdrop-blur-[4px] flex items-end md:items-center justify-center md:p-5"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={initialAddress ? 'Edit delivery address' : 'Add delivery address'}
        className="w-full h-[100dvh] md:h-[min(88dvh,780px)] md:max-w-[560px] bg-[var(--taj-bg)] md:rounded-[30px] overflow-hidden flex flex-col shadow-2xl border-0 md:border md:border-[var(--taj-border)] animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ====================================================== */}
        {/* STEP 1: INTERACTIVE MAP PINNING SCREEN (SAVERA STYLE)  */}
        {/* ====================================================== */}
        <div className={step === 'map' ? 'flex flex-col flex-1 min-h-0 relative' : 'hidden'}>
          {/* Floating Top Back Button & Area Search Bar */}
          <div className="absolute top-3.5 left-3.5 right-3.5 z-[1000] flex items-start gap-2.5">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close address picker"
              className="w-11 h-11 rounded-full bg-[var(--taj-surface)] border border-[var(--taj-border)] text-[var(--taj-ink)] shadow-lg flex items-center justify-center shrink-0 cursor-pointer hover:scale-105 active:scale-95 transition"
            >
              <ArrowLeft className="w-5 h-5 stroke-[2.2]" />
            </button>

            <div ref={searchBoxRef} className="flex-1 relative">
              <div className="h-11 rounded-full bg-[var(--taj-surface)] border border-[var(--taj-border)] shadow-lg px-4 flex items-center gap-2 focus-within:border-[var(--taj-pine)] transition">
                <Search className="w-4 h-4 text-[var(--taj-coral)] shrink-0" />
                <input
                  type="text"
                  value={searchInput}
                  onFocus={() => {
                    if (searchResults.length > 0 || searchInput.trim().length >= 2) {
                      setShowSuggestions(true);
                    }
                  }}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search an area, street or landmark"
                  autoComplete="off"
                  className="flex-1 min-w-0 bg-transparent text-[13px] font-semibold text-[var(--taj-ink)] placeholder:text-[var(--taj-ink-muted)] focus:outline-none"
                />
                {searchLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--taj-coral)] shrink-0" />
                ) : searchInput ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setSearchInput('');
                      setSearchResults([]);
                      setShowSuggestions(false);
                    }}
                    className="w-6 h-6 rounded-full bg-[var(--taj-surface-soft)] text-[var(--taj-ink-muted)] flex items-center justify-center cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : null}
              </div>

              {showSuggestions && searchInput.trim().length >= 2 && (
                <div className="absolute top-[calc(100%+8px)] left-0 right-0 rounded-[22px] bg-[var(--taj-surface)] border border-[var(--taj-border)] shadow-2xl overflow-hidden max-h-[240px] overflow-y-auto divide-y divide-[var(--taj-border)] z-[1100]">
                  {searchResults.length === 0 && !searchLoading ? (
                    <div className="px-4 py-3 flex items-center gap-2.5 text-[var(--taj-ink-muted)]">
                      <MapPin className="w-4 h-4 shrink-0" />
                      <div>
                        <p className="text-[12px] font-bold text-[var(--taj-ink)]">
                          No matching locations found
                        </p>
                        <p className="text-[10.5px]">
                          Try searching an area in Ramanagara or drag the pin on the map
                        </p>
                      </div>
                    </div>
                  ) : (
                    searchResults.map((sug) => (
                      <button
                        key={sug.place_id}
                        type="button"
                        onClick={() => handleSelectSuggestion(sug)}
                        className="w-full px-4 py-2.5 text-left flex items-start gap-2.5 hover:bg-[var(--taj-coral-soft)]/60 transition cursor-pointer"
                      >
                        <MapPin className="w-4 h-4 text-[var(--taj-coral)] shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)] truncate">
                            {sug.title || sug.description}
                          </p>
                          {sug.subtitle && (
                            <p className="text-[11px] text-[var(--taj-ink-muted)] truncate">
                              {sug.subtitle}
                            </p>
                          )}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Interactive Map Viewport */}
          <div className="smm-addr-map-viewport relative flex-1 min-h-0 bg-[var(--taj-surface-soft)]">
            <div ref={mapContainerRef} className="w-full h-full z-0" />

            {/* Street / Satellite HD Toggle Pill */}
            <div
              className="absolute top-[76px] right-3.5 z-[999] inline-flex items-center p-1 rounded-full bg-[var(--taj-surface)]/95 backdrop-blur-md border border-[var(--taj-border)] shadow-lg"
              role="group"
              aria-label="Map layer view"
            >
              <button
                type="button"
                onClick={() => handleSwitchLayer('street')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold transition cursor-pointer ${
                  layerType === 'street'
                    ? 'bg-[var(--taj-pine)] text-[var(--taj-cta-text)] shadow-sm'
                    : 'text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)]'
                }`}
              >
                <MapIcon className="w-3.5 h-3.5" />
                <span>Street</span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchLayer('satellite')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-extrabold transition cursor-pointer ${
                  layerType === 'satellite'
                    ? 'bg-[var(--taj-pine)] text-[var(--taj-cta-text)] shadow-sm'
                    : 'text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)]'
                }`}
              >
                <Satellite className="w-3.5 h-3.5" />
                <span>Satellite</span>
              </button>
            </div>

            {/* Subtle Helper Pill */}
            <div className="hidden sm:inline-flex items-center gap-1.5 absolute bottom-4 left-3.5 z-[999] px-3 py-1.5 rounded-full bg-[var(--taj-surface)]/92 backdrop-blur-md border border-[var(--taj-border)] shadow-md text-[10.5px] font-bold text-[var(--taj-ink)] pointer-events-none max-w-[340px] truncate">
              <MapPin className="w-3 h-3 text-[var(--taj-coral)] shrink-0" />
              <span className="truncate">{mapHelperText}</span>
            </div>

            {/* Floating "Current location" GPS Pill */}
            <button
              type="button"
              onClick={handleDetectGps}
              className={`absolute bottom-4 right-3.5 z-[1000] inline-flex items-center gap-2 px-4 py-2.5 rounded-full border text-[12px] font-extrabold shadow-lg transition cursor-pointer active:scale-95 ${
                gpsPulse ? 'animate-bounce' : ''
              } ${
                gpsStatus === 'detecting' || gpsStatus === 'refining'
                  ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8]'
                  : gpsStatus === 'refined'
                  ? 'bg-[#ECFDF5] border-[#6EE7B7] text-[#047857]'
                  : 'bg-[var(--taj-surface)] border-[var(--taj-border)] text-[var(--taj-ink)] hover:border-[var(--taj-coral)]'
              }`}
            >
              {gpsStatus === 'detecting' || gpsStatus === 'refining' ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <Crosshair
                  className={`w-4 h-4 shrink-0 ${
                    gpsStatus === 'refined' ? 'text-current' : 'text-[var(--taj-coral)]'
                  }`}
                />
              )}
              <span>
                {gpsStatus === 'detecting'
                  ? 'Locating you...'
                  : gpsStatus === 'refining'
                  ? `Refining${gpsAccuracy ? ` (±${gpsAccuracy}m)` : '...'}`
                  : gpsStatus === 'refined'
                  ? `Refine Closer${gpsAccuracy && gpsAccuracy < 999 ? ` (±${gpsAccuracy}m)` : ''}`
                  : 'Current location'}
              </span>
            </button>
          </div>

          {/* Bottom Sheet: Address Preview & Confirm & Proceed */}
          <div className="bg-[var(--taj-surface)] rounded-t-[26px] border-t border-[var(--taj-border)] shadow-[0_-10px_30px_rgba(34,11,20,0.1)] px-5 pt-4 pb-5 space-y-3 z-[1001] shrink-0">
            <div className="flex items-start gap-3">
              <span className="w-10 h-10 rounded-2xl bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center shrink-0 mt-0.5">
                <MapPin className="w-5 h-5" />
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-[16px] md:text-[17px] font-extrabold text-[var(--taj-ink)] leading-snug truncate">
                  {areaHeadline}
                </h3>
                <p className="text-[12px] text-[var(--taj-ink-muted)] leading-relaxed line-clamp-2 mt-0.5">
                  {localityPreview}
                </p>
              </div>
            </div>

            <div
              className={`px-3 py-2 rounded-2xl border flex items-center gap-2 text-[11.5px] font-bold ${
                !hasPinned
                  ? 'bg-[var(--taj-bg)] border-[var(--taj-border)] text-[var(--taj-ink-muted)]'
                  : isOutOfZone
                  ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                  : 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  !hasPinned
                    ? 'bg-[var(--taj-coral)]'
                    : isOutOfZone
                    ? 'bg-[#DC2626]'
                    : 'bg-[#16A34A] animate-pulse'
                }`}
              />
              <span>
                {!hasPinned
                  ? `Compulsory: Pin your location within ${maxRadiusKm} km of ${anchorTextLabel}`
                  : isOutOfZone
                  ? `${roadDistanceKm} km away • Outside ${maxRadiusKm} km delivery zone`
                  : `${roadDistanceKm} km from ${anchorTextLabel} • Within delivery zone`}
              </span>
            </div>

            {mapAlert && (
              <div className="px-3 py-2 rounded-2xl bg-[#FFFBEB] border border-[#F59E0B]/35 text-[11.5px] font-bold text-[#92400E]">
                {mapAlert}
              </div>
            )}

            <button
              type="button"
              onClick={handleConfirmPinAndProceed}
              className="w-full py-3.5 px-5 rounded-full bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-[var(--taj-cta-text)] text-[13.5px] font-extrabold shadow-md flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] transition"
            >
              <span>Confirm &amp; proceed</span>
              <ArrowRight className="w-4 h-4 stroke-[2.4]" />
            </button>
          </div>
        </div>

        {/* ====================================================== */}
        {/* STEP 2: LOCATION & RECEIVER DETAILS FORM               */}
        {/* ====================================================== */}
        {step === 'details' && (
          <div className="flex flex-col flex-1 min-h-0 animate-pop-in">
            {/* Sticky Details Header */}
            <div className="px-4 py-3.5 bg-[var(--taj-surface)] border-b border-[var(--taj-border)] flex items-center justify-between gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setStep('map')}
                aria-label="Back to map"
                className="w-9 h-9 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-4 h-4 stroke-[2.3]" />
              </button>

              <div className="min-w-0 flex-1 text-center">
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--taj-coral)]">
                  Step 2 of 2 • Doorstep Details
                </p>
                <h3 className="text-[15px] font-extrabold text-[var(--taj-ink)] truncate">
                  {String(detectedMeta.area || 'Location Details').split(',')[0].trim() || 'Location Details'}
                </h3>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close address modal"
                className="w-9 h-9 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4 stroke-[2.3]" />
              </button>
            </div>

            {/* Scrollable Form Cards */}
            <form onSubmit={handleSubmitForm} className="flex flex-col flex-1 min-h-0">
              <div className="flex-1 overflow-y-auto no-scrollbar p-4 space-y-3.5">
                {/* 1. Location Details Card */}
                <div className="taj-surface rounded-[24px] p-4 space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-[14px] font-extrabold text-[var(--taj-ink)]">
                      Location Details
                    </h4>
                    {roadDistanceKm !== null && (
                      <span className="px-2.5 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#065F46] text-[10px] font-extrabold">
                        📍 {roadDistanceKm} km
                      </span>
                    )}
                  </div>

                  {/* Save As Tag Chips (House / Office / Other) */}
                  <div className="grid grid-cols-3 gap-2">
                    {TAG_OPTIONS.map((opt) => {
                      const active = tag === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setTag(opt.id)}
                          className={`py-2.5 px-3 rounded-2xl border text-[12px] font-extrabold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                            active
                              ? 'bg-[var(--taj-pine)] text-[var(--taj-cta-text)] border-[var(--taj-pine)] shadow-sm'
                              : 'bg-[var(--taj-bg)] text-[var(--taj-ink)] border-[var(--taj-border)] hover:border-[var(--taj-coral)]'
                          }`}
                        >
                          <opt.Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* House / Flat / Building / Street */}
                  <div className="space-y-1">
                    <label
                      htmlFor="smm-addr-street"
                      className="block text-[11px] font-extrabold text-[var(--taj-ink-muted)]"
                    >
                      House / Flat / Building / Street *
                    </label>
                    <input
                      ref={streetInputRef}
                      id="smm-addr-street"
                      type="text"
                      value={street}
                      onChange={(e) => setStreet(e.target.value)}
                      placeholder="e.g. #42, 2nd Floor, near Masjid Circle"
                      maxLength={100}
                      required
                      className="w-full px-3.5 py-3 rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[13px] font-semibold text-[var(--taj-ink)] placeholder:text-[var(--taj-ink-muted)]/75 focus:outline-none focus:border-[var(--taj-pine)] transition"
                    />
                  </div>

                  {/* Area / Locality Preview Card with Edit Pin */}
                  <button
                    type="button"
                    onClick={() => setStep('map')}
                    className="w-full text-left p-3 rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)] hover:border-[var(--taj-coral)] transition flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)]">
                        Area / Locality
                      </span>
                      <p className="text-[12px] font-bold text-[var(--taj-ink)] line-clamp-2 mt-0.5">
                        {localityPreview}
                      </p>
                    </div>
                    <span className="inline-flex flex-col items-center justify-center px-2.5 py-1.5 rounded-xl bg-[var(--taj-coral-soft)] text-[var(--taj-ink)] border border-[var(--taj-coral)]/30 text-[10.5px] font-extrabold shrink-0">
                      <MapPin className="w-3.5 h-3.5 text-[var(--taj-coral)] mb-0.5" />
                      <span>Edit</span>
                    </span>
                  </button>

                  {/* Optional Landmark / Doorstep Note */}
                  <div className="space-y-1">
                    <label
                      htmlFor="smm-addr-instructions"
                      className="block text-[11px] font-extrabold text-[var(--taj-ink-muted)]"
                    >
                      Landmark / Delivery Instructions (Optional)
                    </label>
                    <input
                      id="smm-addr-instructions"
                      type="text"
                      value={instructions}
                      onChange={(e) => setInstructions(e.target.value)}
                      placeholder="Ring bell twice, call at gate, opposite bakery..."
                      maxLength={140}
                      className="w-full px-3.5 py-2.5 rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12.5px] font-medium text-[var(--taj-ink)] placeholder:text-[var(--taj-ink-muted)]/75 focus:outline-none focus:border-[var(--taj-pine)] transition"
                    />
                  </div>

                  {/* Set as Default Toggle */}
                  <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer select-none">
                    <div>
                      <span className="block text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                        Set as default delivery address
                      </span>
                      <span className="block text-[10.5px] text-[var(--taj-ink-muted)]">
                        Auto-selected when you open your order tray
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isDefault}
                      onClick={() => setIsDefault((v) => !v)}
                      className={`w-11 h-6 rounded-full p-0.5 transition cursor-pointer shrink-0 ${
                        isDefault ? 'bg-[var(--taj-pine)]' : 'bg-[#CBD5E1]'
                      }`}
                    >
                      <span
                        className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                          isDefault ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </label>
                </div>

                {/* 2. Receiver Details Card */}
                <div className="taj-surface rounded-[24px] p-4 space-y-3">
                  <h4 className="text-[14px] font-extrabold text-[var(--taj-ink)]">
                    Receiver Details
                  </h4>

                  <div className="space-y-1">
                    <label
                      htmlFor="smm-addr-name"
                      className="block text-[11px] font-extrabold text-[var(--taj-ink-muted)]"
                    >
                      Receiver Name *
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-[var(--taj-ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        ref={nameInputRef}
                        id="smm-addr-name"
                        type="text"
                        value={receiverName}
                        onChange={(e) => setReceiverName(e.target.value)}
                        placeholder="Receiver's full name"
                        maxLength={50}
                        required
                        className="w-full pl-10 pr-3.5 py-3 rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[13px] font-semibold text-[var(--taj-ink)] focus:outline-none focus:border-[var(--taj-pine)] transition"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="smm-addr-phone"
                      className="block text-[11px] font-extrabold text-[var(--taj-ink-muted)]"
                    >
                      Receiver Mobile Number *
                    </label>
                    <div className="flex items-center rounded-2xl bg-[var(--taj-bg)] border border-[var(--taj-border)] overflow-hidden focus-within:border-[var(--taj-pine)] transition">
                      <span className="px-3.5 py-3 bg-[var(--taj-surface-soft)] border-r border-[var(--taj-border)] text-[12.5px] font-extrabold text-[var(--taj-ink)] inline-flex items-center gap-1.5 shrink-0 select-none">
                        <span>🇮🇳</span>
                        <span>+91</span>
                      </span>
                      <div className="relative flex-1">
                        <Phone className="w-3.5 h-3.5 text-[var(--taj-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          ref={phoneInputRef}
                          id="smm-addr-phone"
                          type="tel"
                          inputMode="numeric"
                          value={receiverPhone}
                          onChange={(e) =>
                            setReceiverPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
                          }
                          placeholder="10-digit mobile number"
                          maxLength={10}
                          required
                          className="w-full pl-9 pr-3.5 py-3 bg-transparent text-[13px] font-bold tracking-wide text-[var(--taj-ink)] focus:outline-none"
                        />
                      </div>
                    </div>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)] pt-0.5">
                      Delivery partner will call this number upon doorstep arrival
                    </p>
                  </div>
                </div>

                {formError && (
                  <div className="rounded-2xl bg-[#FEF2F2] border border-[#FECACA] px-3.5 py-2.5 text-[12px] font-bold text-[#B91C1C]">
                    {formError}
                  </div>
                )}
              </div>

              {/* Sticky Save CTA Bar */}
              <div className="px-4 py-3.5 bg-[var(--taj-surface)] border-t border-[var(--taj-border)] shrink-0">
                <button
                  type="submit"
                  disabled={saving}
                  className="w-full py-3.5 px-5 rounded-full bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-[var(--taj-cta-text)] text-[13.5px] font-extrabold shadow-md flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] transition disabled:opacity-60"
                >
                  {saving ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Saving Address...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4 stroke-[2.6]" />
                      <span>{initialAddress ? 'Update Address' : 'Save Address'}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
}
