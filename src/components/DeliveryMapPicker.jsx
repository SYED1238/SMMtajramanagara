import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export function DeliveryMapPicker({
  storeLat = 12.7214574,
  storeLng = 77.2829333,
  radiusKm = 7,
  lat = null,
  lng = null,
  onPickCoords,
  heightClass = 'h-[190px]',
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const pinMarkerRef = useRef(null);
  const circleRef = useRef(null);
  const onPickRef = useRef(onPickCoords);
  onPickRef.current = onPickCoords;

  const hasPin = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && (Number(lat) !== 0 || Number(lng) !== 0);
  const targetLat = hasPin ? Number(lat) : Number(storeLat);
  const targetLng = hasPin ? Number(lng) : Number(storeLng);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return undefined;

    const map = L.map(el, {
      center: [targetLat, targetLng],
      zoom: hasPin ? 16 : 14,
      zoomControl: true,
      attributionControl: false,
    });

    L.tileLayer('/api/ola-maps?action=tile&z={z}&x={x}&y={y}', {
      maxZoom: 19,
      minZoom: 10,
    }).addTo(map);

    const storeIcon = L.divIcon({
      className: 'smm-store-pin',
      html: '<div style="background:#341320;color:#FDE68A;padding:2px 8px;border-radius:9999px;font-size:10px;font-weight:800;border:2px solid #FFF;box-shadow:0 3px 10px rgba(0,0,0,0.35);white-space:nowrap;">SMM Kitchen</div>',
      iconSize: [86, 22],
      iconAnchor: [43, 11],
    });
    L.marker([storeLat, storeLng], { icon: storeIcon, interactive: false }).addTo(map);

    circleRef.current = L.circle([storeLat, storeLng], {
      radius: Math.max(1, Number(radiusKm) || 7) * 1000,
      color: '#112A25',
      weight: 1.5,
      opacity: 0.45,
      fillColor: '#E88C7E',
      fillOpacity: 0.06,
    }).addTo(map);

    const customerIcon = L.divIcon({
      className: 'smm-cust-pin',
      html: '<div style="width:26px;height:26px;background:#E88C7E;border:3px solid #FFF;border-radius:50% 50% 50% 0;transform:rotate(-45deg);box-shadow:0 4px 12px rgba(52,19,32,0.45);display:flex;align-items:center;justify-content:center;"><div style="width:8px;height:8px;background:#112A25;border-radius:50%;transform:rotate(45deg);"></div></div>',
      iconSize: [28, 34],
      iconAnchor: [14, 30],
    });

    const marker = L.marker([targetLat, targetLng], {
      draggable: true,
      icon: customerIcon,
    }).addTo(map);

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      onPickRef.current?.({
        lat: Number(pos.lat.toFixed(6)),
        lng: Number(pos.lng.toFixed(6)),
      });
    });

    map.on('click', (ev) => {
      const nextLat = Number(ev.latlng.lat.toFixed(6));
      const nextLng = Number(ev.latlng.lng.toFixed(6));
      marker.setLatLng([nextLat, nextLng]);
      onPickRef.current?.({ lat: nextLat, lng: nextLng });
    });

    mapRef.current = map;
    pinMarkerRef.current = marker;

    setTimeout(() => {
      try {
        map.invalidateSize();
      } catch {}
    }, 150);

    return () => {
      try {
        map.remove();
      } catch {}
      mapRef.current = null;
      pinMarkerRef.current = null;
      circleRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!mapRef.current || !pinMarkerRef.current) return;
    if (hasPin) {
      pinMarkerRef.current.setLatLng([targetLat, targetLng]);
      mapRef.current.setView([targetLat, targetLng], Math.max(mapRef.current.getZoom(), 15), { animate: true });
    }
  }, [hasPin, targetLat, targetLng]);

  useEffect(() => {
    if (circleRef.current) {
      circleRef.current.setRadius(Math.max(1, Number(radiusKm) || 7) * 1000);
    }
  }, [radiusKm]);

  return (
    <div className="space-y-1">
      <div
        ref={containerRef}
        className={`${heightClass} w-full rounded-2xl overflow-hidden border border-[var(--taj-border)] bg-[var(--taj-surface-soft)] relative z-0`}
      />
      <p className="text-[10px] text-[var(--taj-ink-muted)] font-medium">
        Tap map or drag pin to set your exact delivery doorstep.
      </p>
    </div>
  );
}
