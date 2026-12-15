import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeHrefOrSrc, sanitizeUrl } from '../securityUtils.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('Phase 5 — Portals Doorstep GPS, DOM XSS & Race Guard Audit', () => {
  it('sanitizeHrefOrSrc & sanitizeUrl block javascript:/vbscript:/SVG-data URIs without corrupting query strings', () => {
    assert.equal(sanitizeHrefOrSrc('javascript:alert(1)', '#'), '#');
    assert.equal(sanitizeHrefOrSrc('JaVaScRiPt:alert(1)', ''), '');
    assert.equal(sanitizeHrefOrSrc('\x00  java\nscript:alert(1)', '#'), '#');
    assert.equal(sanitizeHrefOrSrc('vbscript:msgbox(1)', '#'), '#');
    assert.equal(sanitizeHrefOrSrc('data:text/html,<script>alert(1)</script>', '#'), '#');
    assert.equal(sanitizeHrefOrSrc('data:image/svg+xml;base64,PHN2Zz4=', '', { allowDataImage: true }), '');
    assert.equal(sanitizeHrefOrSrc('data:image/png;base64,iVBORw0KGgo=', '', { allowDataImage: false }), '');
    assert.equal(sanitizeHrefOrSrc('data:image/png;base64,iVBORw0KGgo=', '', { allowDataImage: true }), 'data:image/png;base64,iVBORw0KGgo=');

    const mapsUrl = 'https://www.google.com/maps/search/?api=1&query=12.7214,77.2829';
    assert.equal(sanitizeHrefOrSrc(mapsUrl, '#'), mapsUrl);
    assert.equal(sanitizeHrefOrSrc('/images/taj-logo.png', '#'), '/images/taj-logo.png');
    assert.equal(sanitizeHrefOrSrc('//evil.example.com/phish', '#'), '#');

    assert.equal(sanitizeUrl('javascript:alert(1)', '/fallback.png'), '/fallback.png');
    assert.equal(sanitizeUrl('https://cdn.example.com/a?x=1&y=2', '#'), 'https://cdn.example.com/a?x=1&amp;y=2');
  });

  it('React storefront components validate image src and external map href via sanitizeHrefOrSrc', () => {
    const dishImageJsx = fs.readFileSync(path.join(ROOT_DIR, 'src/components/DishImage.jsx'), 'utf8');
    const brandLogoJsx = fs.readFileSync(path.join(ROOT_DIR, 'src/components/BrandLogo.jsx'), 'utf8');
    const storeFooterJsx = fs.readFileSync(path.join(ROOT_DIR, 'src/components/StoreFooter.jsx'), 'utf8');

    assert.match(dishImageJsx, /sanitizeHrefOrSrc\(String\(src \|\| ''\),\s*'',\s*\{\s*allowDataImage:\s*true\s*\}\)/);
    assert.match(brandLogoJsx, /sanitizeHrefOrSrc\(logoImage,\s*'\/images\/taj-logo\.png'/);
    assert.match(brandLogoJsx, /sanitizeHrefOrSrc\(mapUrl,\s*''\)/);
    assert.match(storeFooterJsx, /sanitizeHrefOrSrc\(selectedBranch\.mapUrl,\s*''\)/);
  });

  it('owner.js and delivery.js escape dynamic status/period strings and sanitize rider avatar src', () => {
    const ownerJs = fs.readFileSync(path.join(ROOT_DIR, 'owner.js'), 'utf8');
    const deliveryJs = fs.readFileSync(path.join(ROOT_DIR, 'delivery.js'), 'utf8');

    assert.doesNotMatch(ownerJs, /<span class="status-badge \$\{status\}">/);
    assert.match(ownerJs, /<span class="status-badge \$\{safeStatus\}">\$\{safeStatusLabel\}<\/span>/);
    assert.match(ownerJs, /\$\{escapeHtml\(String\(order\.status \|\| 'delivered'\)\.replace\(\/_\/g,\s*' '\)\)\}/);
    assert.match(ownerJs, /Period:\s*\$\{escapeHtml\(bounds\.label\)\}/);
    assert.match(ownerJs, /Audited Horizon:\s*<strong>\$\{escapeHtml\(bounds\.label\)\}<\/strong>/);

    assert.match(deliveryJs, /const safeAvatarUrl = sanitizeUrl\(url,\s*'\/avatars\/rider-1\.svg'\);/);
    assert.match(deliveryJs, /<img src="\$\{safeAvatarUrl\}"/);
  });

  it('delivery.js preserves saved timestamp on restore, guards coarse overwrite in sync, and hardens CNR & modal close', () => {
    const deliveryJs = fs.readFileSync(path.join(ROOT_DIR, 'delivery.js'), 'utf8');

    // 1. restoreRiderGpsState keeps real cached fix timestamp (never Date.now())
    assert.match(deliveryJs, /riderLiveLocation\.lastUpdated\s*=\s*savedTime;/);
    assert.doesNotMatch(deliveryJs, /Keep restored fix valid while background watchPosition acquires a fresh satellite lock/);

    // 2. requestLiveGpsSyncForPickup handleSuccess protects fresh <=150m GPS lock from coarse 151-1000m overwrites
    assert.match(deliveryJs, /\} else if \(hasFreshAccurateFix\) \{\s*updateGpsStatusBadge\('active',\s*`Live GPS/);

    // 3. renderPortal does not falsely auto-close confirm modal on un-synced optimistic pendingStatusSync
    assert.match(deliveryJs, /\['delivered',\s*'undelivered',\s*'cancelled'\]\.includes\(freshConfirm\.status\)\s*&&\s*!freshConfirm\.pendingStatusSync/);

    // 4. openUnreachableModal triggers triggerNativeSingleLocationFix() and clears timerStorageKey on server failure
    const unrIdx = deliveryJs.indexOf('function openUnreachableModal(orderId)');
    assert.ok(unrIdx !== -1);
    const unrSlice = deliveryJs.slice(unrIdx, unrIdx + 4000);
    assert.match(unrSlice, /if\s*\(\s*!isRiderGpsSyncedAndFresh\(\)\s*\)/);
    assert.match(unrSlice, /triggerNativeSingleLocationFix\(\);[\s\S]*navigator\.geolocation\.getCurrentPosition/);
    assert.match(unrSlice, /waitRes\.serverPromise\.catch[\s\S]*localStorage\.removeItem\(timerStorageKey\)/);
  });

  it('dataService.updateOrderStatus rolls back optimistic status on HTTP 5xx server error while keeping offline pendingStatusSync', async () => {
    const dataServiceJs = fs.readFileSync(path.join(ROOT_DIR, 'dataService.js'), 'utf8');
    assert.match(dataServiceJs, /const isAuthoritativeRejection = Number\.isFinite\(httpStatus\) && httpStatus >= 400;/);

    const prevLs = globalThis.localStorage;
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    };

    try {
      const { dataService } = await import('../dataService.js');
      const sample500Order = {
        id: '#TAJ-P5-500',
        status: 'on_the_way',
        stepIndex: 3,
        statusLabel: 'Out for Delivery',
        eta: '5 - 10 Minutes',
        assignedRiderPin: '1111',
        assignedRiderName: 'Ravi',
        paymentMethod: 'COD',
        paymentStatus: 'Unpaid (COD)'
      };
      const sampleOfflineOrder = {
        id: '#TAJ-P5-NET',
        status: 'on_the_way',
        stepIndex: 3,
        statusLabel: 'Out for Delivery',
        eta: '5 - 10 Minutes',
        assignedRiderPin: '1111',
        assignedRiderName: 'Ravi',
        paymentMethod: 'COD',
        paymentStatus: 'Unpaid (COD)'
      };
      dataService.ordersCache = [
        structuredClone(sample500Order),
        structuredClone(sampleOfflineOrder)
      ];
      globalThis.localStorage.setItem('quickbite_orders', JSON.stringify(dataService.ordersCache));

      const origOrderAction = dataService._orderAction;
      const origBroadcast = dataService._ensureBroadcastSubscribedAndSend;
      dataService._ensureBroadcastSubscribedAndSend = async () => true;

      try {
        // HTTP 500 from server must roll back 'delivered'
        dataService._orderAction = async () => {
          const e = new Error('Internal Server Error');
          e.status = 500;
          throw e;
        };
        const attempt500 = dataService.updateOrderStatus('#TAJ-P5-500', 'delivered', 'rider', {
          riderLat: 12.7215,
          riderLng: 77.2829
        });
        await assert.rejects(() => attempt500.serverPromise, /Internal Server Error/);
        const after500 = dataService.getOrderById('#TAJ-P5-500');
        assert.equal(after500.status, 'on_the_way');
        assert.equal(after500.pendingStatusSync, undefined);

        // Pure network failure (no HTTP status) keeps pendingStatusSync = true for offline queue drain
        dataService._orderAction = async () => {
          throw new TypeError('Failed to fetch');
        };
        const attemptOffline = dataService.updateOrderStatus('#TAJ-P5-NET', 'delivered', 'rider', {
          riderLat: 12.7215,
          riderLng: 77.2829
        });
        await assert.rejects(() => attemptOffline.serverPromise, /Failed to fetch/);
        const afterOffline = dataService.getOrderById('#TAJ-P5-NET');
        assert.equal(afterOffline.status, 'delivered');
        assert.equal(afterOffline.pendingStatusSync, true);
      } finally {
        dataService._orderAction = origOrderAction;
        dataService._ensureBroadcastSubscribedAndSend = origBroadcast;
      }
    } finally {
      globalThis.localStorage = prevLs;
    }
  });

  it('admin.js and owner.js enforce double-submit advance locks and isolate corner vs rider payout listeners', () => {
    const adminJs = fs.readFileSync(path.join(ROOT_DIR, 'admin.js'), 'utf8');
    const ownerJs = fs.readFileSync(path.join(ROOT_DIR, 'owner.js'), 'utf8');

    assert.match(adminJs, /renderOrders\._inFlightAdvance/);
    assert.match(adminJs, /btnOverdueQuickAccept\.disabled = true/);
    assert.match(ownerJs, /document\.querySelectorAll\('\.btn-mark-payout-paid:not\(\.btn-mark-corner-paid\)'\)/);
    assert.match(ownerJs, /finally\s*\{\s*if\s*\(activeInFlightPayoutPins\)\s*activeInFlightPayoutPins\.delete\(pin\);\s*btn\.disabled\s*=\s*false;/);
  });
});
