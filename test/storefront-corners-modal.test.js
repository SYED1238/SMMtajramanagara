import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  applyCornerPrepTimesMap,
  normalizeKitchenPrepRange,
  resolveCornerPrepTimeRange,
} from '../functions/api/_corners.js';
import {
  RESTAURANT_ANCHOR,
  formatCornerDistanceLabel,
  formatCornerPrepChipText,
  getCornerDeliveryBadgeText,
} from '../src/services/dataService.js';

const ROOT = path.resolve('.');
const readFile = (relPath) => fs.readFileSync(path.join(ROOT, relPath), 'utf8');

describe('Storefront Corners Explorer Dark Bottom Sheet & Helpers', () => {
  it('1. Formats corner prep chips accurately across instant, explicit corner, and kitchen fallback ranges', () => {
    assert.equal(formatCornerPrepChipText(null), '⏱ Prep ~15-20 mins');
    assert.equal(
      formatCornerPrepChipText({ minMins: 0, maxMins: 0, source: 'corner' }),
      '⚡ Instant / Pre-cooked'
    );
    assert.equal(
      formatCornerPrepChipText({ minMins: 12, maxMins: 18, source: 'corner' }),
      '⏱ Prep 12-18 mins'
    );
    assert.equal(
      formatCornerPrepChipText({ minMins: 20, maxMins: 20, source: 'corner' }),
      '⏱ Prep 20 mins'
    );
    assert.equal(
      formatCornerPrepChipText({ minMins: 15, maxMins: 25, source: 'main_hours' }),
      '⏱ Est. 15-25 mins'
    );
  });

  it('2. Hydrates corner prep times map and resolves corner prep ranges with kitchen fallback', () => {
    const kitchenPrep = normalizeKitchenPrepRange({
      kitchenPrepMinMins: 18,
      kitchenPrepMaxMins: 28,
    });
    const corners = applyCornerPrepTimesMap(
      [
        { id: 'c_juice', name: 'Juice Bar', cornerType: 'personal' },
        { id: 'c_kebab', name: 'Kebab House', cornerType: 'outside' },
      ],
      {
        c_kebab: { minMins: 10, maxMins: 14 },
      }
    );

    const juicePrep = resolveCornerPrepTimeRange(corners[0], kitchenPrep);
    const kebabPrep = resolveCornerPrepTimeRange(corners[1], kitchenPrep);

    assert.equal(juicePrep.minMins, 18);
    assert.equal(juicePrep.maxMins, 28);
    assert.notEqual(juicePrep.source, 'corner');

    assert.equal(kebabPrep.minMins, 10);
    assert.equal(kebabPrep.maxMins, 14);
    assert.equal(kebabPrep.source, 'corner');
  });

  it('3. Formats corner distance/location labels and delivery fee chips cleanly', () => {
    assert.equal(
      formatCornerDistanceLabel({ cornerType: 'personal', locationLabel: 'Inside SMM Taj Main' }, RESTAURANT_ANCHOR),
      'Inside SMM Taj Main'
    );
    const distLabel = formatCornerDistanceLabel(
      {
        cornerType: 'outside',
        lat: RESTAURANT_ANCHOR.lat + 0.015,
        lng: RESTAURANT_ANCHOR.lng + 0.015,
      },
      RESTAURANT_ANCHOR
    );
    assert.match(distLabel, /^\d+\.\d+ km from SMM Taj$/);
    assert.equal(
      formatCornerDistanceLabel({ cornerType: 'outside', addressLabel: 'Station Road' }, RESTAURANT_ANCHOR),
      'Station Road'
    );

    assert.equal(getCornerDeliveryBadgeText({ cornerOnlyDeliveryMode: 'free' }), 'Free Corner Delivery');
    assert.equal(
      getCornerDeliveryBadgeText({ cornerOnlyDeliveryMode: 'fixed', cornerOnlyDeliveryFee: 25 }),
      '₹25 Delivery'
    );
    assert.equal(
      getCornerDeliveryBadgeText({ cornerOnlyDeliveryMode: 'rider_distance' }),
      'Rider Distance Fee'
    );
  });

  it('4. CSS enforces zero-blur dark obsidian sheet, GPU origin-anchored motion, staggered cards, and reduced-motion rules', () => {
    const css = readFile('src/index.css');

    // Backdrop & card tokens
    assert.match(css, /\.corners-modal-backdrop\s*\{[\s\S]*z-index:\s*48;[\s\S]*background:\s*rgba\(8,\s*8,\s*10,\s*0\.78\);[\s\S]*backdrop-filter:\s*none;/);
    assert.match(css, /\.corners-modal-backdrop\s*\{[\s\S]*transition:\s*opacity 180ms ease-out/);
    assert.match(css, /\.corners-modal-card\s*\{[\s\S]*background:\s*#161412;[\s\S]*border:\s*1px solid rgba\(255,\s*198,\s*128,\s*0\.16\);[\s\S]*transform-origin:\s*34% 100%;/);
    assert.match(css, /transform:\s*translate3d\(0,\s*44px,\s*0\)\s*scale\(0\.9\);/);
    assert.match(css, /transition:\s*transform 260ms cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\),\s*opacity 260ms cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\);/);
    assert.match(css, /will-change:\s*auto;/);
    assert.match(css, /\.corners-modal-backdrop\.is-animating \.corners-modal-card\s*\{[\s\S]*will-change:\s*transform,\s*opacity;/);
    assert.match(css, /\.corners-modal-backdrop\.open \.corners-modal-card\.is-dragging\s*\{[\s\S]*transition:\s*none;/);

    // Header clearance & stagger
    assert.match(css, /\.corners-modal-header\s*\{[\s\S]*padding:\s*18px 46px 16px;/);
    assert.match(css, /@keyframes cornersCardEnter/);
    assert.match(css, /corner-showcase-card:nth-child\(2\)\s*\{\s*animation-delay:\s*35ms;\s*\}/);
    assert.match(css, /corner-showcase-card:nth-child\(n\+6\)\s*\{\s*animation-delay:\s*140ms;\s*\}/);

    // Mobile bottom sheet & safe area
    assert.match(css, /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*\.corners-modal-backdrop\s*\{[\s\S]*align-items:\s*flex-end;/);
    assert.match(css, /border-radius:\s*26px 26px 0 0;/);
    assert.match(css, /max-height:\s*88dvh;/);
    assert.match(css, /padding-bottom:\s*env\(safe-area-inset-bottom,\s*0px\);/);
    assert.match(css, /\.corners-modal-header\s*\{[\s\S]*padding:\s*24px 12px 14px;/);

    // Reduced motion support
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  it('5. CornersExplorerModal implements drag bar, scrollTop swipe guard, animation cleanup, directory/detail views, and mini cart bar', () => {
    const jsx = readFile('src/components/CornersExplorerModal.jsx');

    assert.match(jsx, /id="corners-sheet-drag-bar"/);
    assert.match(jsx, /className="corners-sheet-drag-bar"/);
    assert.match(jsx, /className="corners-sheet-drag-pill"/);
    assert.match(jsx, /finishAnimation/);
    assert.match(jsx, /onTransitionEnd/);
    assert.match(jsx, /setTimeout\(\(\)\s*=>\s*\{[\s\S]*300\)/);
    assert.match(jsx, /scrollEl\.scrollTop\s*!==\s*0/);
    assert.match(jsx, /scrollEl\.scrollTop\s*<=\s*0/);
    assert.match(jsx, /is-dragging/);
    assert.match(jsx, /SMM Taj Partner & Inside Counters/);
    assert.match(jsx, /Explore Food Corners/);
    assert.match(jsx, /Browse Main Kitchen/);
    assert.match(jsx, /All Corners/);
    assert.match(jsx, /corners-modal-cart-bar/);
    assert.match(jsx, /View Cart/);
  });

  it('6. App, TopBar, BottomNav, and MenuPage wire Corners Explorer triggers cleanly without breaking corner isolation', () => {
    const appJsx = readFile('src/App.jsx');
    const topBarJsx = readFile('src/components/TopBar.jsx');
    const bottomNavJsx = readFile('src/components/BottomNav.jsx');
    const menuPageJsx = readFile('src/components/MenuPage.jsx');

    assert.match(topBarJsx, /id:\s*'corners',\s*label:\s*'Corners',\s*onClick:\s*onOpenCorners/);
    assert.match(bottomNavJsx, /id:\s*'corners',\s*label:\s*'Corners',\s*Icon:\s*Store,\s*action:\s*onOpenCorners/);
    assert.match(menuPageJsx, /id="menu-explore-corners-btn"/);
    assert.match(menuPageJsx, /Explore Corners \(\{outletCorners\.length\}\)/);

    assert.match(appJsx, /applyCornerPrepTimesMap/);
    assert.match(appJsx, /cornersExplorerOpen/);
    assert.match(appJsx, /<CornersExplorerModal/);
  });
});
