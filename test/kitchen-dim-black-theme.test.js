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

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractDimBlackCssBlock(css) {
  const marker = 'DIM BLACK GLASSMORPHISM & OBSIDIAN STUDIO THEME';
  const start = css.indexOf(marker);
  assert.notEqual(start, -1, 'Dim Black theme section must exist in admin-vibe.css');
  const printMarker = '@media print';
  const end = css.indexOf(printMarker, start);
  return end === -1 ? css.slice(start) : css.slice(start, end);
}

test('KITCHEN PORTAL DIM BLACK GLASS THEME — PARITY & SAFETY SUITE (SMM)', async (t) => {
  const adminHtml = readProjectFile('admin.html');
  const adminJs = readProjectFile('admin.js');
  const adminVibeCss = readProjectFile('admin-vibe.css');

  await t.test('1. admin.html applies FOUC prevention, Obsidian Studio backdrop, dropdown toggle, and 4 KPI orbs', () => {
    assert.match(adminHtml, /localStorage\.getItem\(['"]smmtaj_kitchen_theme['"]\)/);
    assert.match(adminHtml, /dataset\.kitchenTheme\s*=\s*['"]dim-black['"]/);
    assert.match(adminHtml, /<div class="kitchen-studio-bg" aria-hidden="true">/);
    assert.match(adminHtml, /class="kitchen-studio-grid"/);
    assert.match(adminHtml, /class="kitchen-studio-wash"/);
    assert.match(adminHtml, /class="kitchen-studio-horizon"/);
    assert.doesNotMatch(adminHtml, /kitchen-ambient-orb/);

    // WebGL Boot Loader must still be preserved
    assert.match(adminHtml, /id="kitchen-boot-loader"/);

    // Theme switcher button must live inside dropdown and not in top header
    const dropdownStart = adminHtml.indexOf('id="admin-menu-dropdown"');
    const headerEnd = adminHtml.indexOf('</header>');
    assert.notEqual(dropdownStart, -1);
    assert.notEqual(headerEnd, -1);
    const dropdownHtml = adminHtml.slice(dropdownStart, headerEnd);
    assert.match(dropdownHtml, /id="btn-admin-theme-toggle"/);
    assert.equal(adminHtml.indexOf('id="btn-admin-theme-toggle"'), adminHtml.lastIndexOf('id="btn-admin-theme-toggle"'));

    // KPI art orbs present ONLY on the 4 live pipeline KPI tiles
    const kpiStart = adminHtml.indexOf('<div class="orders-kpi-grid">');
    const kpiEnd = adminHtml.indexOf('class="revenue-overview-card"', kpiStart);
    assert.notEqual(kpiStart, -1);
    assert.notEqual(kpiEnd, -1);
    const kpiHtml = adminHtml.slice(kpiStart, kpiEnd);

    const orbContainers = kpiHtml.match(/class="kpi-art-orbs"/g) || [];
    const orbDots = kpiHtml.match(/class="kpi-orb kpi-orb-[123]"/g) || [];
    assert.equal(orbContainers.length, 4);
    assert.equal(orbDots.length, 12);

    const deliveredIdx = kpiHtml.indexOf('data-filter="delivered"');
    assert.notEqual(deliveredIdx, -1);
    assert.equal(kpiHtml.slice(deliveredIdx).includes('kpi-art-orbs'), false);
  });

  await t.test('2. admin-vibe.css preserves Pearl default, Boot Loader, bar-free header, and leaves toggles untouched', () => {
    // Bar-free header rules
    assert.match(adminVibeCss, /body\.admin-body \.admin-header\s*\{[\s\S]*?background:\s*transparent\s*!important/);
    assert.match(adminVibeCss, /body\.admin-body \.admin-header\s*\{[\s\S]*?box-shadow:\s*none\s*!important/);

    // Hidden by default in Pearl Glass theme
    assert.match(adminVibeCss, /\.kitchen-studio-bg,\s*\.kpi-art-orbs\s*\{\s*display:\s*none;\s*\}/);

    // Boot loader intact
    assert.match(adminVibeCss, /\.kitchen-boot-loader\s*\{/);

    // Dim Black theme block checks
    const dimBlackBlock = extractDimBlackCssBlock(adminVibeCss);
    const dimBlackNoComments = stripCssComments(dimBlackBlock);

    assert.match(dimBlackNoComments, /html\[data-kitchen-theme="dim-black"\]/);
    assert.match(dimBlackNoComments, /html\[data-kitchen-theme="dim-black"\]\s+body\.admin-body\s+#view-menu\s+\.categories-section/);
    assert.match(dimBlackNoComments, /html\[data-kitchen-theme="dim-black"\]\s+body\.admin-body\s+#view-orders\s+\.orders-kpi-grid\s+\.kpi-card\.kpi-has-orders/);
    assert.match(dimBlackNoComments, /html\[data-kitchen-theme="dim-black"\]\s+body\.admin-body\s+#view-corners\s+\.corner-admin-card/);
    assert.match(dimBlackNoComments, /html\[data-kitchen-theme="dim-black"\]\s+body\.admin-body\s+\.dish-variants-builder-group/);
    assert.match(dimBlackNoComments, /html\[data-kitchen-theme="dim-black"\]\s+body\.admin-body\s+\.cod-distance-readout/);
    assert.match(dimBlackNoComments, /html\[data-kitchen-theme="dim-black"\]\s+body\.admin-body\s+\.cod-readout-unit/);
    assert.match(dimBlackNoComments, /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);

    const protectedToggleSelectors = [
      '.btn-admin-menu-toggle',
      '.admin-switch',
      '.admin-slider',
      '.switch-toggle',
      '.switch-slider',
      '.btn-daily-restock-toggle',
      '.daily-restock-knob',
      '.daily-restock-pill',
      '.btn-stock-toggle',
      '.btn-modal-stock-pill'
    ];
    for (const sel of protectedToggleSelectors) {
      assert.equal(
        dimBlackNoComments.includes(sel),
        false,
        `Dim Black theme must NOT override toggle selector "${sel}"`
      );
    }

    // Print safety reset present
    const printIdx = adminVibeCss.indexOf('@media print');
    assert.notEqual(printIdx, -1);
    const printBlock = adminVibeCss.slice(printIdx);
    assert.match(printBlock, /html\[data-kitchen-theme="dim-black"\]\s+body\.admin-body/);
    assert.match(printBlock, /body\.admin-body \.kitchen-studio-bg/);
    assert.match(printBlock, /body\.admin-body #kitchen-boot-loader/);
  });

  await t.test('3. admin.js persists theme switcher and toggles kpi-has-orders & has-live-orders dynamically', () => {
    assert.match(adminJs, /const KITCHEN_THEME_STORAGE_KEY = ['"]smmtaj_kitchen_theme['"]/);
    assert.match(adminJs, /function applyKitchenTheme\(themeName\)/);
    assert.match(adminJs, /function toggleKitchenTheme\(\)/);
    assert.match(adminJs, /btnAdminThemeToggle\.addEventListener\(['"]click['"]/);
    assert.match(adminJs, /e\.key === KITCHEN_THEME_STORAGE_KEY/);
    assert.match(adminJs, /cardEl\.classList\.toggle\(['"]kpi-has-orders['"],\s*Boolean\(hasOrders\)\)/);
    assert.match(adminJs, /cardEl\.classList\.remove\(['"]kpi-has-orders['"]\)/);
    assert.match(adminJs, /capsuleBtnOrders\.classList\.toggle\(['"]has-live-orders['"],\s*activeCount > 0\)/);
  });
});
