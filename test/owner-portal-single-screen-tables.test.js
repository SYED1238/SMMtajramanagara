import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { wireResponsiveViewToggle } from '../owner.js';

const ROOT = process.cwd();
const ownerCss = fs.readFileSync(path.join(ROOT, 'owner.css'), 'utf8');
const ownerJs = fs.readFileSync(path.join(ROOT, 'owner.js'), 'utf8');

function createMockToggle({ initialWidth = 1280 } = {}) {
  const createBtn = (view) => {
    const classes = new Set(['btn-view-toggle', ...(view === 'cards' ? ['active'] : [])]);
    return {
      getAttribute: (name) => (name === 'data-view' ? view : null),
      classList: {
        contains: (c) => classes.has(c),
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, force) => {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) {
            classes.add(c);
          } else {
            classes.delete(c);
          }
        }
      },
      closest: (sel) => (sel === '.btn-view-toggle' ? btnObj(view) : null),
      _classes: classes
    };
  };

  const btns = {
    cards: createBtn('cards'),
    table: createBtn('table')
  };
  function btnObj(view) {
    return btns[view];
  }
  btns.cards.closest = (sel) => (sel === '.btn-view-toggle' ? btns.cards : null);
  btns.table.closest = (sel) => (sel === '.btn-view-toggle' ? btns.table : null);

  let clickHandler = null;
  const toggleEl = {
    dataset: {},
    querySelectorAll: (sel) => (sel === '.btn-view-toggle' ? [btns.cards, btns.table] : []),
    addEventListener: (ev, fn) => {
      if (ev === 'click') clickHandler = fn;
    }
  };

  const cardsEl = { style: { display: '' } };
  const tableEl = { style: { display: '' } };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  let mediaChangeCb = null;

  globalThis.window = {
    innerWidth: initialWidth,
    matchMedia: () => ({
      addEventListener: (ev, fn) => {
        if (ev === 'change') mediaChangeCb = fn;
      }
    })
  };
  globalThis.document = {
    getElementById: (id) => {
      if (id === 'test-cards') return cardsEl;
      if (id === 'test-table') return tableEl;
      return null;
    }
  };

  return {
    toggleEl,
    btns,
    cardsEl,
    tableEl,
    triggerClick: (view) => clickHandler?.({ target: btns[view] }),
    triggerResize: (width) => {
      globalThis.window.innerWidth = width;
      mediaChangeCb?.();
    },
    restore: () => {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    }
  };
}

describe('OWNER PORTAL SINGLE-SCREEN TABLE FIT & VIEW TOGGLE SUITE', () => {
  it('1. owner.css enforces single-screen table wrapping, desktop non-sticky actions, and responsive breakpoints', () => {
    assert.match(ownerCss, /\.owner-table\s*\{[\s\S]*?white-space:\s*normal;/);
    assert.match(ownerCss, /@media\s*\(min-width:\s*769px\)\s*\{\s*\.owner-table\s+\.sticky-action\s*\{\s*position:\s*static;/);
    assert.match(ownerCss, /body\.owner-body\s+#owner-payout-table\s+\.payout-actions-cell/);
    assert.match(ownerCss, /body\.owner-body\s+#owner-rider-table\s*\{/);
    assert.match(ownerCss, /body\.owner-body\s+#owner-orders-table\s+\.order-location-cell/);
    assert.match(ownerCss, /@media\s*\(max-width:\s*1366px\)\s+and\s+\(min-width:\s*769px\)/);
    assert.match(ownerCss, /@media\s*\(max-width:\s*1160px\)\s+and\s+\(min-width:\s*769px\)/);
    assert.match(ownerCss, /@media\s*\(max-width:\s*960px\)\s+and\s+\(min-width:\s*769px\)/);
    assert.match(ownerCss, /@media\s*\(max-width:\s*768px\)\s*\{\s*body\.owner-body\s+\.owner-table\s*\{\s*min-width:\s*760px;/);
  });

  it('2. owner.js uses wireResponsiveViewToggle for all 4 views, applies compact cell classes, and wraps corner tables', () => {
    assert.match(ownerJs, /wireResponsiveViewToggle\(document\.getElementById\('orders-view-toggle'\),\s*'orders-cards-container',\s*'orders-table-wrapper'\)/);
    assert.match(ownerJs, /wireResponsiveViewToggle\(document\.getElementById\('rider-view-toggle'\),\s*'rider-cards-container',\s*'rider-table-wrapper'\)/);
    assert.match(ownerJs, /wireResponsiveViewToggle\(document\.getElementById\('cash-view-toggle'\),\s*'cash-cards-container',\s*'cash-table-wrapper'\)/);
    assert.match(ownerJs, /wireResponsiveViewToggle\(document\.getElementById\('payout-view-toggle'\),\s*'payout-cards-container',\s*'payout-table-wrapper'\)/);

    assert.match(ownerJs, /class="rider-upi-vpa"/);
    assert.match(ownerJs, /class="owner-km-chip"/);
    assert.match(ownerJs, /owner-money-cell/);
    assert.match(ownerJs, /class="payout-actions-cell"/);
    assert.match(ownerJs, /<div class="owner-table-wrapper">\s*<table class="owner-cut-table">/);

    const hoistIdx = ownerJs.indexOf('let isOwnerCodControlsWired = false;');
    const funcIdx = ownerJs.indexOf('function resolveOwnerCodBlockTarget');
    assert.ok(hoistIdx > 0 && funcIdx > hoistIdx, 'COD controls state must remain hoisted before usage');
  });

  it('3. wireResponsiveViewToggle syncs desktop/mobile defaults and honors explicit user toggles', () => {
    const mock = createMockToggle({ initialWidth: 1280 });
    try {
      wireResponsiveViewToggle(mock.toggleEl, 'test-cards', 'test-table');
      assert.equal(mock.btns.table.classList.contains('active'), true);
      assert.equal(mock.btns.cards.classList.contains('active'), false);

      mock.triggerResize(600);
      assert.equal(mock.btns.cards.classList.contains('active'), true);
      assert.equal(mock.btns.table.classList.contains('active'), false);

      mock.triggerClick('table');
      assert.equal(mock.toggleEl.dataset.userToggled, '1');
      assert.equal(mock.cardsEl.style.display, 'none');
      assert.equal(mock.tableEl.style.display, 'block');

      mock.triggerResize(500);
      assert.equal(mock.btns.table.classList.contains('active'), true, 'Explicit user selection persists across media changes');
    } finally {
      mock.restore();
    }
  });
});
