import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

test('Phase 4: Admin Portal includes Corners management modal, Ola/Leaflet map picker, two-price row & silent outside_only filter', () => {
  const adminHtml = readProjectFile('admin.html');
  const adminJs = readProjectFile('admin.js');

  assert.match(adminHtml, /id="capsule-btn-corners"/);
  assert.match(adminHtml, /id="view-corners"/);
  assert.match(adminHtml, /id="modal-corner-backdrop"/);
  assert.match(adminHtml, /id="corner-leaflet-map"/);
  assert.match(adminHtml, /id="cat-corner-select"/);
  assert.match(adminHtml, /id="dish-corner-select"/);
  assert.match(adminHtml, /id="dish-two-price-row"/);

  assert.match(adminJs, /isMainKitchenOrderVisible/);
  assert.match(adminJs, /outside_only/);
  assert.match(adminJs, /multiCornerPickupMode/);
  assert.match(adminJs, /initCornerMapPicker/);
});

test('Phase 5: /corner partner portal routing, 2-mode stock UI, isolation & Play Store PWA manifest', () => {
  const cornerHtml = readProjectFile('corner.html');
  const cornerJs = readProjectFile('corner.js');
  const workerJs = readProjectFile('worker.js');
  const viteConfig = readProjectFile('vite.config.js');
  const swJs = readProjectFile('public/sw.js');
  const manifestCorner = JSON.parse(readProjectFile('public/manifest-corner.json'));

  assert.match(workerJs, /'\/corner':\s*'\/corner\.html'/);
  assert.match(viteConfig, /'\/corner':\s*'\/corner\.html'/);
  assert.match(viteConfig, /corner:\s*path\.resolve\(rootDir,\s*'corner\.html'\)/);
  assert.ok(swJs.includes("'/corner.html'"));
  assert.equal(manifestCorner.start_url, '/corner.html');
  assert.ok(manifestCorner.icons.every(i => i.purpose === 'any' || i.purpose === 'maskable'));

  assert.match(cornerHtml, /id="corner-lock-overlay"/);
  assert.match(cornerHtml, /id="btn-corner-shop-toggle"/);
  assert.match(cornerHtml, /id="corner-locked-banner"/);
  assert.match(cornerHtml, /id="corner-alarm-banner"/);
  assert.match(cornerHtml, /id="corner-view-orders"/);
  assert.match(cornerHtml, /id="corner-view-menu"/);

  assert.match(cornerJs, /action=corner_poll&corner_id=/);
  assert.match(cornerJs, /toggleCornerDishStock\(currentCornerId,\s*dishId,\s*mode\)/);
  assert.match(cornerJs, /data-stock-mode="today"/);
  assert.match(cornerJs, /data-stock-mode="manual"/);
  assert.match(cornerJs, /data-stock-mode="on"/);
  assert.match(cornerJs, /Hand Over to SMM Taj Main/);
  assert.match(cornerJs, /Ready for Rider Dispatch/);

  assert.ok(!cornerJs.includes('customerPhone'));
  assert.ok(!cornerJs.includes('deliveryAddress'));
  assert.ok(!cornerJs.includes('ownerMarkup'));
});

test('Phase 6a: React Customer Storefront & dataService auto-hide disabled corners and isolate Main Menu', async () => {
  const appJsx = readProjectFile('src/App.jsx');
  const menuPageJsx = readProjectFile('src/components/MenuPage.jsx');
  const { dataService } = await import('../dataService.js');

  assert.match(appJsx, /outletCorners/);
  assert.match(appJsx, /mainMenuItems/);
  assert.match(menuPageJsx, /outletCorners/);

  dataService.saveCornersCache([
    { id: 'c_off_1', name: 'Juice Shop', cornerType: 'outside', isEnabledByKitchen: false, isOpen: true },
    { id: 'c_off_2', name: 'Ice Cream', cornerType: 'personal', isEnabledByKitchen: false, isOpen: true }
  ]);
  assert.equal(dataService.isAnyCornerEnabledForStorefront(), false);

  dataService.saveCornersCache([
    { id: 'c_off_1', name: 'Juice Shop', cornerType: 'outside', isEnabledByKitchen: true, isOpen: false }
  ]);
  assert.equal(dataService.isAnyCornerEnabledForStorefront(), true);
});

test('Phase 6b: Rider Portal directs pickup GPS navigation & label directly to Outside Corner when pickupLocationType is outside_corner', () => {
  const deliveryJs = readProjectFile('delivery.js');

  assert.match(deliveryJs, /function getOrderPickupTarget\(order\)/);
  assert.match(deliveryJs, /pickupType === 'outside_corner'/);
  assert.match(deliveryJs, /Navigate to Corner/);
  assert.match(deliveryJs, /data-pickuplat="\$\{pickupTarget\.lat\}"/);
  assert.match(deliveryJs, /data-pickuplng="\$\{pickupTarget\.lng\}"/);
  assert.match(deliveryJs, /Heading to Corner:/);
});

test('Phase 7: Owner Portal Corners view separates ledgers, calculates Software Fee deduction & publishes item cuts', async () => {
  const ownerHtml = readProjectFile('owner.html');
  const ownerJs = readProjectFile('owner.js');
  const { splitOrderMainVsCornerAmount } = await import('../owner.js');

  assert.match(ownerHtml, /id="owner-nav-corners"/);
  assert.match(ownerHtml, /id="view-owner-corners"/);
  assert.match(ownerHtml, /id="owner-toggle-corners-coupons"/);
  assert.match(ownerHtml, /id="owner-toggle-corners-dynamic"/);
  assert.match(ownerHtml, /id="btn-publish-corner-cuts"/);
  assert.match(ownerJs, /renderOwnerCornersView/);
  assert.match(ownerJs, /dataService\.markCornerPaid/);
  assert.match(ownerJs, /dataService\.saveCornerItemCuts/);

  const mainOrder = splitOrderMainVsCornerAmount({
    id: '#TAJ-1001',
    orderScope: 'main_only',
    total: '₹420'
  });
  assert.equal(mainOrder.mainShare, 420);
  assert.equal(mainOrder.outsidePassThrough, 0);

  const mixedOrder = splitOrderMainVsCornerAmount({
    id: '#TAJ-1002',
    orderScope: 'mixed',
    total: '₹350',
    cornerAccounting: {
      ownerMarkupTotal: 20,
      corners: {
        corner_juice: {
          cornerType: 'outside',
          cornerSubtotal: 100,
          ownerMarkupTotal: 20,
          couponCornerBearerShare: 0,
          netCornerShare: 100
        }
      }
    }
  });
  assert.equal(mixedOrder.outsidePassThrough, 100);
  assert.equal(mixedOrder.ownerMarkup, 20);
  assert.equal(mixedOrder.mainShare, 250);

  const splitOrder = splitOrderMainVsCornerAmount({
    id: '#TAJ-1003',
    orderScope: 'outside_only',
    total: '₹100',
    cornerAccounting: {
      ownerMarkupTotal: 20,
      corners: {
        corner_fastfood: {
          cornerType: 'outside',
          cornerSubtotal: 100,
          ownerMarkupTotal: 20,
          couponCornerBearerShare: 10,
          netCornerShare: 90
        }
      }
    }
  });
  assert.equal(splitOrder.outsidePassThrough, 90);
  assert.equal(splitOrder.mainShare, 10);
});

test('Phase 8: Corner launcher template & config exist in public/', () => {
  const launcherHtml = readProjectFile('public/corner-launcher-template/index.html');
  const launcherJson = JSON.parse(readProjectFile('public/corner-launcher-template/corners.json'));

  assert.match(launcherHtml, /setRestaurantBaseUrl/);
  assert.ok(Array.isArray(launcherJson.restaurants) && launcherJson.restaurants.length >= 1);
});
