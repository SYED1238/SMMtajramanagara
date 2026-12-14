import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncPageScrollLock } from '../src/utils/scrollLock.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

function collectSourceFiles(dirRel) {
  const results = [];
  const walk = (absDir) => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const full = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(js|jsx|mjs)$/.test(entry.name)) {
        results.push(path.relative(ROOT_DIR, full).replace(/\\/g, '/'));
      }
    }
  };
  walk(path.join(ROOT_DIR, dirRel));
  return results;
}

function createMockClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...tokens) {
      tokens.forEach((t) => set.add(t));
    },
    remove(...tokens) {
      tokens.forEach((t) => set.delete(t));
    },
    toggle(token, force) {
      if (force === undefined) {
        if (set.has(token)) { set.delete(token); return false; }
        set.add(token); return true;
      }
      if (force) { set.add(token); return true; }
      set.delete(token); return false;
    },
    contains(token) {
      return set.has(token);
    },
    [Symbol.iterator]() {
      return set.values();
    },
  };
}

function createMockElement(id, extraClasses = []) {
  const attrs = new Map();
  return {
    id,
    hidden: false,
    style: { overflow: '', display: '' },
    classList: createMockClassList(extraClasses),
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
  };
}

function createMockDocument(modalIds) {
  const elements = new Map();
  for (const id of modalIds) {
    elements.set(id, createMockElement(id));
  }
  const body = createMockElement('body');
  const documentElement = createMockElement('html');

  return {
    body,
    documentElement,
    hidden: false,
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelectorAll() {
      return [...elements.values()].filter(
        (el) => el.getAttribute('data-scroll-lock-overlay') === 'open' || el.classList.contains('open')
      );
    },
  };
}

describe('Customer Storefront Scroll-Lock Manager, Swipe Cleanup & Mobile GPU Hardening', () => {
  it('1. syncPageScrollLock() locks html + body across stacked modals and clears both + stale classes when closed', () => {
    const doc = createMockDocument([
      'corners-explorer-modal',
      'checkout-modal',
      'address-picker-modal',
      'dish-detail-modal',
    ]);

    const corners = doc.getElementById('corners-explorer-modal');
    corners.setAttribute('data-scroll-lock-overlay', 'open');
    corners.classList.add('open');
    assert.equal(syncPageScrollLock(doc), true);
    assert.equal(doc.body.style.overflow, 'hidden');
    assert.equal(doc.documentElement.style.overflow, 'hidden');

    // Stack second modal, then close first -> must remain locked
    const checkout = doc.getElementById('checkout-modal');
    checkout.setAttribute('data-scroll-lock-overlay', 'open');
    corners.setAttribute('data-scroll-lock-overlay', 'closed');
    corners.classList.remove('open');
    assert.equal(syncPageScrollLock(doc), true);
    assert.equal(doc.body.style.overflow, 'hidden');
    assert.equal(doc.documentElement.style.overflow, 'hidden');

    // Close final modal with stale body/html lock classes -> clears all locks
    checkout.removeAttribute('data-scroll-lock-overlay');
    doc.body.classList.add('auth-modal-open', 'food-modal-open', 'custom-modal-open');
    doc.documentElement.classList.add('my-orders-modal-open', 'cart-drawer-open');
    assert.equal(syncPageScrollLock(doc), false);
    assert.equal(doc.body.style.overflow, '');
    assert.equal(doc.documentElement.style.overflow, '');
    assert.equal(doc.body.classList.contains('auth-modal-open'), false);
    assert.equal(doc.body.classList.contains('food-modal-open'), false);
    assert.equal(doc.body.classList.contains('custom-modal-open'), false);
    assert.equal(doc.documentElement.classList.contains('my-orders-modal-open'), false);
    assert.equal(doc.documentElement.classList.contains('cart-drawer-open'), false);
  });

  it('2. Centralized scroll lock has zero scattered overflow mutations in src/ and recovers on popstate, pageshow & visibilitychange', () => {
    const srcFiles = collectSourceFiles('src');
    for (const relPath of srcFiles) {
      if (relPath === 'src/utils/scrollLock.js') continue;
      const content = readProjectFile(relPath);
      const directMutations = content.match(/document\.(body|documentElement)\.style\.overflow\s*=/g) || [];
      assert.equal(
        directMutations.length,
        0,
        `${relPath} must not mutate document.body/documentElement.style.overflow directly outside src/utils/scrollLock.js`
      );
    }

    const appJsx = readProjectFile('src/App.jsx');
    assert.match(appJsx, /window\.addEventListener\('popstate',\s*onPopStateLockSync\)/);
    assert.match(appJsx, /window\.addEventListener\('pageshow',\s*onPageShowLockSync\)/);
    assert.match(appJsx, /document\.addEventListener\('visibilitychange',\s*onVisibilityLockSync\)/);

    const doc = createMockDocument(['dish-detail-modal']);
    const listeners = {};
    const mockWin = {
      addEventListener(evt, fn) {
        listeners[evt] = listeners[evt] || [];
        listeners[evt].push(fn);
      },
    };
    mockWin.addEventListener('popstate', () => syncPageScrollLock(doc));
    mockWin.addEventListener('pageshow', () => syncPageScrollLock(doc));
    mockWin.addEventListener('visibilitychange', () => {
      if (!doc.hidden) syncPageScrollLock(doc);
    });

    doc.body.style.overflow = 'hidden';
    doc.documentElement.style.overflow = 'hidden';
    doc.documentElement.classList.add('checkout-modal-open');
    listeners.popstate.forEach((fn) => fn());
    assert.equal(doc.body.style.overflow, '');
    assert.equal(doc.documentElement.style.overflow, '');
    assert.equal(doc.documentElement.classList.contains('checkout-modal-open'), false);

    doc.body.style.overflow = 'hidden';
    doc.documentElement.style.overflow = 'hidden';
    listeners.pageshow.forEach((fn) => fn());
    assert.equal(doc.body.style.overflow, '');
    assert.equal(doc.documentElement.style.overflow, '');

    doc.body.style.overflow = 'hidden';
    doc.documentElement.style.overflow = 'hidden';
    doc.hidden = false;
    listeners.visibilitychange.forEach((fn) => fn());
    assert.equal(doc.body.style.overflow, '');
    assert.equal(doc.documentElement.style.overflow, '');
  });

  it('3. All storefront React modals wire useModalScrollLock + data-scroll-lock-overlay and CornersExplorerModal cleans up interrupted swipes', () => {
    const modalFiles = [
      'src/components/AddressPickerModal.jsx',
      'src/components/AvatarPickerModal.jsx',
      'src/components/CategoryExplorerModal.jsx',
      'src/components/CheckoutModal.jsx',
      'src/components/CornersExplorerModal.jsx',
      'src/components/DeleteAccountModal.jsx',
      'src/components/DishDetailModal.jsx',
      'src/components/MyOrdersModal.jsx',
      'src/components/TrackOrderModal.jsx',
    ];
    for (const relPath of modalFiles) {
      const code = readProjectFile(relPath);
      assert.match(code, /useModalScrollLock\(/, `${relPath} must use useModalScrollLock`);
      assert.match(code, /data-scroll-lock-overlay=/, `${relPath} must mark overlay with data-scroll-lock-overlay`);
    }

    const cornersJsx = readProjectFile('src/components/CornersExplorerModal.jsx');
    assert.match(cornersJsx, /window\.addEventListener\('blur',\s*handleDragInterrupted\)/);
    assert.match(cornersJsx, /document\.addEventListener\('visibilitychange',\s*handleVisibilityInterrupted\)/);
    assert.match(cornersJsx, /window\.removeEventListener\('blur',\s*handleDragInterrupted\)/);
    assert.match(cornersJsx, /document\.removeEventListener\('visibilitychange',\s*handleVisibilityInterrupted\)/);
  });

  it('4. src/index.css and style.css remove heavy backdrop-filter blurs on mobile modals & repeating cards', () => {
    const indexCss = readProjectFile('src/index.css');
    const mobileBlockMatch = indexCss.match(
      /MOBILE GPU SCROLL & MODAL COMPOSITING OPTIMIZATION[\s\S]*?@media\s*\(max-width:\s*768px\)\s*\{([\s\S]*?)\}\s*$/
    );
    assert.ok(mobileBlockMatch, 'src/index.css must include the mobile GPU compositing optimization block');
    const reactMobileBlock = mobileBlockMatch[1];
    for (const sel of [
      '.taj-modal-backdrop',
      '[data-scroll-lock-overlay]',
      '.taj-dish-card .taj-card-pill-blur',
      '.restaurant-status-tag',
      '.hero-closed-card',
      '.taj-nav-capsule',
      '.taj-topbar-chrome',
    ]) {
      assert.ok(reactMobileBlock.includes(sel), `src/index.css mobile GPU block must cover ${sel}`);
    }
    const reactBlurMatches = reactMobileBlock.match(/backdrop-filter:\s*blur\(8px\)/g) || [];
    assert.ok(reactBlurMatches.length >= 2 && reactBlurMatches.length <= 4, 'Only top chrome keeps subtle blur(8px) on mobile in src/index.css');

    const styleCss = readProjectFile('style.css');
    const portalBlockMatch = styleCss.match(
      /MOBILE GPU SCROLL & MODAL COMPOSITING OPTIMIZATION[\s\S]*?@media\s*\(max-width:\s*768px\)\s*\{([\s\S]*?)\}\s*$/
    );
    assert.ok(portalBlockMatch, 'style.css must include the mobile GPU compositing optimization block');
    const portalBlock = portalBlockMatch[1];
    for (const sel of [
      '.cat-viewall-backdrop',
      '.order-modal-backdrop',
      '.unlocked-bar-inner',
      '.toast',
      '.floating-capsule',
      '.corner-page-topbar',
    ]) {
      assert.ok(portalBlock.includes(sel), `style.css mobile GPU block must cover ${sel}`);
    }
  });
});
