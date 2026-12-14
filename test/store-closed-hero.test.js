import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { getStoreClosedDisplayInfo } from '../src/services/dataService.js';

const ROOT = process.cwd();
const heroBannerJsx = fs.readFileSync(path.join(ROOT, 'src', 'components', 'HeroBanner.jsx'), 'utf8');
const storeBannerJsx = fs.readFileSync(path.join(ROOT, 'src', 'components', 'StoreStatusBanner.jsx'), 'utf8');
const menuPageJsx = fs.readFileSync(path.join(ROOT, 'src', 'components', 'MenuPage.jsx'), 'utf8');
const appJsx = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
const indexCss = fs.readFileSync(path.join(ROOT, 'src', 'index.css'), 'utf8');

describe('STOREFRONT CLOSED HERO SHOWCASE & MENU NOTICE STRIP', () => {
  it('1. Computes opening_soon showcase metadata before opening hours in IST', () => {
    // 10:15:00 IST = 04:45:00 UTC
    const morningIst = new Date('2026-12-12T04:45:00Z');
    const info = getStoreClosedDisplayInfo(
      { openTime: '11:00 AM', closeTime: '11:30 PM', storeOpen: true },
      morningIst
    );
    assert.equal(info.closedMode, 'opening_soon');
    assert.equal(info.hasTimer, true);
    assert.equal(info.headline, 'Kitchen Opening Soon');
    assert.equal(info.heroTitleLine1, 'Kitchen Opens');
    assert.equal(info.heroTitleLine2, 'at 11:00 AM');
    assert.equal(info.pillLead, 'Opening Soon');
    assert.match(info.pillCountdown, /^Reopens in 45m/);
    assert.match(info.menuBadgeText, /^Opens in 45m/);
    assert.equal(info.heroHoursText, 'Open from 11:00 AM to 11:30 PM');
  });

  it('2. Computes closed_night showcase metadata after closing hours in IST', () => {
    // 23:45:00 IST = 18:15:00 UTC
    const nightIst = new Date('2026-12-12T18:15:00Z');
    const info = getStoreClosedDisplayInfo(
      { openTime: '11:00 AM', closeTime: '11:30 PM', storeOpen: true },
      nightIst
    );
    assert.equal(info.closedMode, 'closed_night');
    assert.equal(info.hasTimer, true);
    assert.equal(info.headline, 'Kitchen Closed for the Night');
    assert.equal(info.heroTitleLine1, 'Closed for');
    assert.equal(info.heroTitleLine2, 'the Night');
    assert.equal(info.pillLead, 'Closed Tonight');
    assert.match(info.pillCountdown, /^Opens 11:00 AM/);
    assert.equal(info.menuBadgeText, 'Opens 11:00 AM');
  });

  it('3. Computes manual_paused metadata when storeOpen=false during operating hours and honors storeClosedReason', () => {
    // 14:00:00 IST = 08:30:00 UTC
    const afternoonIst = new Date('2026-12-12T08:30:00Z');
    const info = getStoreClosedDisplayInfo(
      {
        openTime: '11:00 AM',
        closeTime: '11:30 PM',
        storeOpen: false,
        storeClosedReason: 'Private event catering until 4 PM'
      },
      afternoonIst
    );
    assert.equal(info.closedMode, 'manual_paused');
    assert.equal(info.hasTimer, false);
    assert.equal(info.headline, 'Kitchen Temporarily Closed');
    assert.equal(info.heroTitleLine1, 'Temporarily');
    assert.equal(info.heroTitleLine2, 'Closed Now');
    assert.equal(info.heroHoursText, 'Private event catering until 4 PM');
    assert.equal(info.heroHintText, 'Open from 11:00 AM to 11:30 PM');
    assert.match(info.menuStripSub, /Private event catering until 4 PM/);
    assert.equal(info.menuBadgeText, 'Resuming Shortly');
  });

  it('4. Renders closed showcase inside HeroBanner, hides duplicate top closed banner, and renders menu notice strip', () => {
    assert.match(storeBannerJsx, /if \(statusMode !== 'rush'\) return null;/);

    assert.match(heroBannerJsx, /id="hero-closed-showcase"/);
    assert.match(heroBannerJsx, /id="hero-closed-title"/);
    assert.match(heroBannerJsx, /id="hero-closed-card"/);
    assert.match(heroBannerJsx, /whitespace-normal/);
    assert.ok(heroBannerJsx.includes("'Browse Menu'"), 'Hero CTA must switch to Browse Menu while closed/rush');

    assert.match(menuPageJsx, /id="menu-closed-strip"/);
    assert.match(menuPageJsx, /id="menu-closed-strip-title"/);
    assert.match(menuPageJsx, /id="menu-closed-strip-sub"/);
    assert.match(menuPageJsx, /id="menu-closed-strip-badge"/);

    assert.match(appJsx, /getStoreClosedDisplayInfo/);
    assert.match(appJsx, /closedInfo=\{closedDisplayInfo\}/);

    assert.match(indexCss, /\.taj-hero-surface\.is-kitchen-closed/);
    assert.match(indexCss, /\.taj-hero-surface\.is-kitchen-closed\.closed-mode-night/);
    assert.match(indexCss, /\.menu-closed-strip\.is-closed-night/);
    assert.match(indexCss, /\[data-theme='plum'\] \.menu-closed-strip/);
  });
});
