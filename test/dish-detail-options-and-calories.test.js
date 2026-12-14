import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  classifyDishProfile,
  estimateDishCalories,
  formatCaloriesValue,
  normalizeDetailOptions,
  parseCaloriesNumber,
  resolveDishDetailPresentation,
} from '../api/_dishDetails.js';

const ROOT = path.resolve('.');
const readProjectFile = (relPath) => fs.readFileSync(path.join(ROOT, relPath), 'utf8');

describe('Dish Detail Options, Smart kcal Estimator & Storefront Modal Fix', () => {
  it('1. Keeps api/_dishDetails.js and functions/api/_dishDetails.js byte-for-byte identical', () => {
    const nodeMod = readProjectFile('api/_dishDetails.js');
    const cfMod = readProjectFile('functions/api/_dishDetails.js');
    assert.equal(nodeMod, cfMod);
  });

  it('2. Parses, formats, classifies, and estimates dish calories accurately across SMM categories', () => {
    assert.equal(parseCaloriesNumber('420 kcal'), 420);
    assert.equal(parseCaloriesNumber(0), null);
    assert.equal(parseCaloriesNumber(''), null);
    assert.equal(formatCaloriesValue('350'), '350 kcal');
    assert.equal(formatCaloriesValue(null, 280), '280 kcal');

    assert.equal(classifyDishProfile({ name: 'Tandoori Chicken', category: 'bbq-tandoori' }), 'bbq_tandoori');
    assert.equal(classifyDishProfile({ name: 'Chicken Mandi', category: 'mandi' }), 'biryani_rice');
    assert.equal(classifyDishProfile({ name: 'Butter Naan', category: 'indian-bread' }), 'roti_bread');
    assert.equal(classifyDishProfile({ name: 'Caramel Custard', category: 'desserts' }), 'dessert_sweet');
    assert.equal(classifyDishProfile({ name: 'Tandoor Non-Veg Platter', category: 'tandoor-non-veg-platter' }), 'combo');
    assert.equal(classifyDishProfile({ name: 'Watermelon Juice', category: 'fresh-juices' }), 'fresh_juice');

    assert.equal(estimateDishCalories({ name: 'Chicken Biryani', category: 'biryani-rice' }), '620 kcal');
    assert.equal(estimateDishCalories({ name: 'Tandoori Roti', category: 'indian-bread' }), '140 kcal');
    assert.equal(estimateDishCalories({ name: 'Watermelon Juice', category: 'fresh-juices' }), '110 kcal');
    assert.equal(estimateDishCalories({ name: 'Cold Coffee', category: 'milkshakes' }), '240 kcal');
  });

  it('3. Resolves auto defaults (hiding spice/sauce on desserts, drinks & rotis) and honors Admin overrides', () => {
    const roti = resolveDishDetailPresentation({ name: 'Butter Naan', category: 'indian-bread' });
    assert.equal(roti.showSpice, false);
    assert.equal(roti.showSauce, false);
    assert.equal(roti.showIngredients, true);
    assert.equal(roti.calories, '240 kcal');
    assert.ok(roti.ingredients.length > 0);

    const dessert = resolveDishDetailPresentation({ name: 'Gulab Jamun', category: 'desserts' });
    assert.equal(dessert.showSpice, false);
    assert.equal(dessert.showSauce, false);
    assert.equal(dessert.calories, '310 kcal');

    const biryani = resolveDishDetailPresentation({ name: 'Chicken Biryani', category: 'biryani-rice' });
    assert.equal(biryani.showSpice, true);
    assert.equal(biryani.showSauce, true);
    assert.equal(biryani.sauceLabel, 'Accompaniment');

    const customized = resolveDishDetailPresentation({
      name: 'Cold Coffee',
      category: 'special-juices-milkshakes',
      calories: '215 kcal',
      detailOptions: normalizeDetailOptions({
        showSpice: true,
        spiceLabel: 'Sugar Level',
        spiceOptions: ['Normal Sugar', 'Less Sugar', 'No Added Sugar'],
        showSauce: false,
        showIngredients: true,
        ingredients: ['Espresso Shot', 'Chilled Milk'],
      }),
    });
    assert.equal(customized.calories, '215 kcal');
    assert.equal(customized.showSpice, true);
    assert.equal(customized.spiceLabel, 'Sugar Level');
    assert.deepEqual(customized.spices, ['Normal Sugar', 'Less Sugar', 'No Added Sugar']);
    assert.equal(customized.showSauce, false);
    assert.deepEqual(customized.ingredients, ['Espresso Shot', 'Chilled Milk']);

    assert.equal(normalizeDetailOptions({ showSpice: null, spiceOptions: [], ingredients: '' }), null);
  });

  it('4. Includes Migration 30 SQL, rollback SQL, and setup schema parity for detail_options', () => {
    const mig = readProjectFile('supabase_migration_30_dish_detail_options.sql');
    const rb = readProjectFile('supabase_rollback_30_dish_detail_options.sql');
    const setup = readProjectFile('supabase_setup_smm.sql');

    assert.match(mig, /ADD COLUMN IF NOT EXISTS detail_options JSONB DEFAULT NULL/);
    assert.match(rb, /DROP COLUMN IF EXISTS detail_options/);
    assert.match(setup, /ADD COLUMN IF NOT EXISTS detail_options JSONB DEFAULT NULL/);
  });

  it('5. Admin Menu Settings exposes kcal quick bar & Food Detail option controls wired through Dual-API', () => {
    const adminHtml = readProjectFile('admin.html');
    const adminJs = readProjectFile('admin.js');
    const nodeAdminStore = readProjectFile('api/admin-store.js');
    const cfAdminStore = readProjectFile('functions/api/admin-store.js');
    const rootDs = readProjectFile('dataService.js');
    const reactDs = readProjectFile('src/services/dataService.js');

    assert.doesNotMatch(adminHtml, /id="dish-calories-input"[^>]*value="560 kcal"/);
    assert.doesNotMatch(adminJs, /dishCaloriesInput\.value\s*=\s*['"]560 kcal['"]/);

    assert.ok(adminHtml.includes('id="btn-dish-kcal-auto"'));
    assert.ok(adminHtml.includes('id="btn-dish-kcal-add-50"'));
    assert.ok(adminHtml.includes('id="btn-dish-kcal-add-100"'));
    assert.match(adminHtml, /data-kcal-delta="-50"/);
    assert.match(adminHtml, /data-kcal-delta="50"/);

    assert.ok(adminHtml.includes('id="dish-detail-options-box"'));
    assert.ok(adminHtml.includes('id="dish-spice-mode"'));
    assert.ok(adminHtml.includes('id="dish-sauce-mode"'));
    assert.ok(adminHtml.includes('id="dish-ingredients-mode"'));
    assert.ok(adminHtml.includes('id="dish-spice-label-input"'));
    assert.ok(adminHtml.includes('id="dish-sauce-label-input"'));

    assert.match(adminJs, /estimateDishCalories\(/);
    assert.match(adminJs, /function populateDishDetailOptionsEditor\(/);
    assert.match(adminJs, /function readDishDetailOptionsFromEditor\(/);

    for (const apiText of [nodeAdminStore, cfAdminStore]) {
      assert.match(apiText, /'detail_options'/);
      assert.match(apiText, /normalizeDetailOptions/);
      assert.match(apiText, /delete (?:dish|updates)\.detail_options/);
    }
    assert.match(rootDs, /detail_options:\s*newDish\.detailOptions\s*\|\|\s*null/);
    assert.match(rootDs, /detail_options:\s*dDetailOptions\s*\|\|\s*null/);
    assert.match(reactDs, /detailOptions:\s*normalizeDetailOptions/);
  });

  it('6. Storefront DishDetailModal places non-overlapping header outside scroll body, resets scrollTop, and threads sauce/spice visibility cleanly', () => {
    const detailModal = readProjectFile('src/components/DishDetailModal.jsx');
    const cartPage = readProjectFile('src/components/CartPage.jsx');
    const appJsx = readProjectFile('src/App.jsx');

    assert.match(detailModal, /className="food-modal-sheet-header[\s\S]*id="food-modal-close"[\s\S]*id="food-modal-fav-btn"[\s\S]*id="food-detail-body"/);
    assert.match(detailModal, /scrollBodyRef\.current\.scrollTop\s*=\s*0/);
    assert.match(detailModal, /resolveDishDetailPresentation\(dish\)/);
    assert.match(detailModal, /id="detail-spice-group-wrap"/);
    assert.match(detailModal, /id="detail-sauce-group-wrap"/);
    assert.match(detailModal, /id="food-detail-ingredients-wrap"/);
    assert.match(detailModal, /spiceLevel:\s*presentation\.showSpice && effectiveSpiceList\.length > 0 \? selectedSpice : ''/);
    assert.match(detailModal, /sauce:\s*presentation\.showSauce && effectiveSauceList\.length > 0 \? selectedSauce : ''/);

    assert.match(cartPage, /entry\.sauce\s*\?\s*\{\s*sauce:\s*entry\.sauce\s*\}\s*:\s*\{\}/);
    assert.match(cartPage, /entry\.spiceLevel,[\s\S]*entry\.sauce,/);
    assert.match(appJsx, /resolveDishDetailPresentation\(dish\)/);
    assert.match(appJsx, /key=\{selectedDish\.id\}/);
  });
});
