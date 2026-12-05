import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { onRequest as adminAuthHandler } from '../functions/api/admin-auth.js';
import { onRequest as checkoutHandler } from '../functions/api/checkout.js';
import { onRequest as orderActionHandler } from '../functions/api/order-action.js';
import { onRequest as cashfreeCreateHandler } from '../functions/api/cashfree-create-order.js';
import { onRequest as cashfreeWebhookHandler } from '../functions/api/cashfree-webhook.js';
import { onRequest as r2UploadHandler } from '../functions/api/r2-upload.js';
import { verifySignedPayload } from '../functions/api/_auth.js';
import {
  normalizeDishFromDb,
  normalizeOrderFromDb,
  computeDishAvailability,
  resolveStoreBranch,
  computeLoyaltyPoints,
  composeFullAddress,
  formatShortAddressDisplay,
} from '../src/services/dataService.js';
import { CATEGORIES, MENU_ITEMS, MENU_POLICIES } from '../src/data/tajData.js';

const TEST_ENV = {
  NODE_ENV: 'test',
  ADMIN_PIN: '6341',
  OWNER_PIN: '9174',
  SESSION_SECRET: 'smm-taj-imperia-test-secret-key-minimum-32-chars',
  STORE_LAT: '12.7214574',
  STORE_LNG: '77.2829333',
  R2_ACCOUNT_ID: 'test-account',
  R2_BUCKET_NAME: 'smm-taj-media',
  R2_ACCESS_KEY_ID: 'test-key',
  R2_SECRET_ACCESS_KEY: 'test-secret-access-key-0123456789abcdef',
  CASHFREE_APP_ID: '',
  CASHFREE_SECRET_KEY: '',
  CASHFREE_WEBHOOK_SECRET: 'whsec_test_secret_12345',
  CASHFREE_ENV: 'TEST',
};

function jsonReq(url, method = 'POST', body = null, headers = {}) {
  return new Request(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:5173',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

const SAMPLE_DISH = {
  id: 'taj-royal-shahi-bowl',
  name: 'Taj Royal Shahi Bowl',
  category: 'bowls',
  price: 349,
  in_stock: true,
  portions: [
    { id: 'regular', label: 'Regular Bowl', delta: 0 },
    { id: 'royal', label: 'Royal Bowl', delta: 90 },
  ],
  ingredients: [
    { id: 'paneer-cubes', name: 'Charred Paneer', defaultQty: 0, extraPrice: 60, maxQty: 3 },
  ],
};

describe('SMM Taj Imperia Backend Security & Logic', () => {
  it('authenticates admin, owner, rider, and rejects wrong PINs', async () => {
    const adminRes = await adminAuthHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/admin-auth', 'POST', { pin: '6341', portal: 'admin' }),
      env: TEST_ENV,
    });
    assert.equal(adminRes.status, 200);
    const adminBody = await adminRes.json();
    assert.equal(adminBody.role, 'admin');
    assert.ok(adminBody.token);

    const ownerRes = await adminAuthHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/admin-auth', 'POST', { pin: '9174', portal: 'owner' }),
      env: TEST_ENV,
    });
    assert.equal(ownerRes.status, 200);
    assert.equal((await ownerRes.json()).role, 'owner');

    const badRes = await adminAuthHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/admin-auth', 'POST', { pin: '0000', portal: 'admin' }),
      env: TEST_ENV,
    });
    assert.equal(badRes.status, 401);
  });

  it('prevents price tampering, computes authoritative portions & ingredients, and validates promos', async () => {
    const res = await checkoutHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/checkout', 'POST', {
        items: [
          {
            id: 'taj-royal-shahi-bowl',
            name: 'Taj Royal Shahi Bowl',
            price: 1, // tampered client price!
            quantity: 1,
            portionId: 'royal', // +90
            ingredientQuantities: { 'paneer-cubes': 2 }, // +120
          },
        ],
        promoCode: 'TAJ15',
        userPhone: '9876543210',
        lat: 12.7214574,
        lng: 77.2829333,
        catalogDishes: [SAMPLE_DISH],
      }),
      env: TEST_ENV,
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.subtotal, 559);
    assert.equal(data.appliedPromo, 'TAJ15');
    assert.equal(data.discount, Math.round(559 * 0.15));
    assert.equal(data.deliveryFee, 0);
    assert.ok(data.checkoutToken);
    assert.equal(verifySignedPayload(data.checkoutToken, TEST_ENV)?.subtotal, 559);
  });

  it('rejects unknown portion options and excessive ingredient quantities', async () => {
    const badPortion = await checkoutHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/checkout', 'POST', {
        items: [{ id: 'taj-royal-shahi-bowl', quantity: 1, portionId: 'hacked-free' }],
        lat: 12.7214574,
        lng: 77.2829333,
        catalogDishes: [SAMPLE_DISH],
      }),
      env: TEST_ENV,
    });
    assert.equal(badPortion.status, 400);

    const badQty = await checkoutHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/checkout', 'POST', {
        items: [{ id: 'taj-royal-shahi-bowl', quantity: 1, ingredientQuantities: { 'paneer-cubes': 99 } }],
        lat: 12.7214574,
        lng: 77.2829333,
        catalogDishes: [SAMPLE_DISH],
      }),
      env: TEST_ENV,
    });
    assert.equal(badQty.status, 400);
  });

  it('applies FREETAJ free delivery promo cleanly on qualifying subtotal', async () => {
    const res = await checkoutHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/checkout', 'POST', {
        items: [{ id: 'taj-royal-shahi-bowl', quantity: 1 }],
        promoCode: 'FREETAJ',
        lat: 12.7214574,
        lng: 77.2829333,
        storeSettings: { freeDeliveryThreshold: 500, deliveryFeeStandard: 35, offerActive: true },
        catalogDishes: [SAMPLE_DISH],
      }),
      env: TEST_ENV,
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.subtotal, 349);
    assert.equal(data.deliveryFee, 0);
    assert.equal(data.appliedPromo, 'FREETAJ');
  });

  it('rejects deliveries outside 7 km radius', async () => {
    const res = await checkoutHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/checkout', 'POST', {
        items: [{ id: 'taj-royal-shahi-bowl', quantity: 1 }],
        lat: 12.9716, // Bengaluru center (~48 km away)
        lng: 77.5946,
        catalogDishes: [SAMPLE_DISH],
      }),
      env: TEST_ENV,
    });
    assert.equal(res.status, 400);
  });

  it('forces COD and rejects client forged Paid status in create_order', async () => {
    const quoteRes = await checkoutHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/checkout', 'POST', {
        items: [{ id: 'taj-royal-shahi-bowl', quantity: 1 }],
        userPhone: '9876543210',
        lat: 12.7214574,
        lng: 77.2829333,
        catalogDishes: [SAMPLE_DISH],
      }),
      env: TEST_ENV,
    });
    const quote = await quoteRes.json();

    const orderRes = await orderActionHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/order-action', 'POST', {
        action: 'create_order',
        checkoutToken: quote.checkoutToken,
        order: {
          customer_name: 'Test Guest',
          customer_phone: '9876543210',
          address: 'Opp Railway Station, Ramanagara',
          payment_status: 'Paid Online',
          is_paid_online: true,
        },
      }),
      env: TEST_ENV,
    });
    assert.equal(orderRes.status, 200);
    const created = await orderRes.json();
    assert.equal(created.order.payment_status, 'Cash on Delivery');
    assert.equal(created.order.is_paid_online, false);
    assert.equal(created.order.total, '₹349');
  });

  it('reports Cashfree unconfigured cleanly and enforces webhook signature + R2 auth', async () => {
    const statusRes = await cashfreeCreateHandler({
      request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/cashfree-create-order', { method: 'GET' }),
      env: TEST_ENV,
    });
    assert.equal(statusRes.status, 200);
    const statusData = await statusRes.json();
    assert.equal(statusData.configured, false);

    const badWebhook = await cashfreeWebhookHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/cashfree-webhook', 'POST', { type: 'PAYMENT_SUCCESS_WEBHOOK' }, {
        'x-webhook-signature': 'invalid-sig',
        'x-webhook-timestamp': String(Date.now()),
      }),
      env: TEST_ENV,
    });
    assert.equal(badWebhook.status, 401);

    const r2NoAuth = await r2UploadHandler({
      request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/r2-upload', { method: 'POST' }),
      env: TEST_ENV,
    });
    assert.equal(r2NoAuth.status, 401);
  });

  it('normalizes live DB dishes, orders, availability, branch config, and loyalty points with zero dummy data', () => {
    const dish = normalizeDishFromDb({
      id: 'live-biryani',
      name: 'Live Nizami Biryani',
      category: 'dum-biryani',
      price: 429,
      diet: 'Non-Veg',
      in_stock: true,
      instructions: JSON.stringify(['Slow steamed in copper handi', 'Served with raita']),
      portions: JSON.stringify([{ id: 'handi', label: 'Clay Handi', delta: 0 }]),
    });
    assert.ok(Array.isArray(dish.instructions));
    assert.equal(dish.instructions.length, 2);
    assert.equal(dish.dietary, 'Non-Veg');

    const cornersMap = new Map([
      ['chai-corner', { id: 'chai-corner', name: 'Chai Corner', isEnabledByKitchen: true, isOpenByCorner: false }],
    ]);
    assert.equal(computeDishAvailability(dish, {}, cornersMap).inStockNow, true);
    assert.equal(
      computeDishAvailability({ ...dish, cornerId: 'chai-corner' }, {}, cornersMap).inStockNow,
      false
    );

    const ord = normalizeOrderFromDb({
      id: '#TAJ-778899',
      created_at: Date.now(),
      status: 'delivered',
      total: '₹500',
      delivery_address: '12th Cross, Ramanagara',
      items: [{ id: 'live-biryani', name: 'Live Nizami Biryani', quantity: 1 }],
    });
    assert.equal(ord.address, '12th Cross, Ramanagara');
    assert.equal(ord.rawStatus, 'delivered');
    assert.equal(computeLoyaltyPoints([]), 0);
    assert.equal(computeLoyaltyPoints([ord]), 100);

    const branch = resolveStoreBranch({
      restaurantName: 'SMM Taj Imperia',
      openTime: '11:00 AM',
      closeTime: '1:30 AM',
      deliveryRadiusKm: 9,
      restaurantPhone: '+91 90000 11111',
    });
    assert.equal(branch.openTime, '11:00 AM');
    assert.equal(branch.closeTime, '1:30 AM');
    assert.equal(branch.deliveryRadiusKm, 9);
    assert.equal(branch.phone, '+91 90000 11111');
  });

  it('enforces SMM Taj Imperia 15 categories, 89 menu items, empty images, veg/non-veg rules, and variant pricing', async () => {
    assert.equal(CATEGORIES.length, 15);
    assert.equal(MENU_ITEMS.length, 89);
    assert.equal(MENU_POLICIES.length, 14);
    assert.ok(CATEGORIES.every(c => (c.image || '') === ''));
    assert.ok(MENU_ITEMS.every(d => (d.image || '') === ''));

    // Empty image in DB must normalize to empty string (no stock/other dish image leakage)
    const emptyImgDish = normalizeDishFromDb({
      id: 'chicken-65',
      name: 'Chicken 65',
      category: 'chinese-dry',
      price: 350,
      image: '',
      diet: 'Non-Veg',
      in_stock: true,
    });
    assert.equal(emptyImgDish.image, '');
    assert.deepEqual(emptyImgDish.spiceLevels, []);

    // Food classification rules (Seafood & Egg must NOT be Vegetarian)
    const seafoodItems = MENU_ITEMS.filter(d => d.category === 'seafood-seasonal');
    const eggItems = MENU_ITEMS.filter(d => d.category === 'egg-items');
    assert.equal(seafoodItems.length, 10);
    assert.equal(eggItems.length, 5);
    assert.ok(seafoodItems.every(d => d.dietary === 'Non-Veg'));
    assert.ok(eggItems.every(d => d.dietary === 'Non-Veg'));

    const vegIds = new Set([
      ...MENU_ITEMS.filter(d => ['indian-bread', 'vegetarian-items', 'desserts'].includes(d.category)).map(d => d.id),
      'jeera-rice',
      'ghee-rice-gr',
      'veg-fried-rice',
      'paneer-fried-rice',
    ]);
    assert.equal(vegIds.size, 18);
    assert.ok(MENU_ITEMS.every(d => d.dietary === (vegIds.has(d.id) ? 'Veg' : 'Non-Veg')));

    const variantItems = MENU_ITEMS.filter(d => Array.isArray(d.portions) && d.portions.length > 0);
    assert.equal(variantItems.length, 11);
    assert.equal(variantItems.reduce((acc, d) => acc + d.portions.length, 0), 22);

    const platter = MENU_ITEMS.find(d => d.id === 'tandoor-non-veg-platter');
    assert.ok(platter);
    assert.equal(platter.price, 2200);
    assert.equal(platter.isCombo, true);
    assert.equal(platter.comboItems.length, 4);
    assert.equal(platter.dietary, 'Non-Veg');

    // Authoritative checkout quote with Half/Full, Mandi Regular/Large, and Combo Platter
    const quoteRes = await checkoutHandler({
      request: jsonReq('https://smmtaj-ramanagara.foodbliz.in/api/checkout', 'POST', {
        items: [
          { id: 'tandoori-chicken', quantity: 1, portionId: 'full' }, // 299 + 251 = 550
          { id: 'mutton-mandi', quantity: 1, portionId: 'large' }, // 1370 + 430 = 1800
          { id: 'tandoor-non-veg-platter', quantity: 1 }, // 2200
        ],
        lat: 12.7214574,
        lng: 77.2829333,
        catalogDishes: MENU_ITEMS,
      }),
      env: TEST_ENV,
    });
    assert.equal(quoteRes.status, 200);
    const quote = await quoteRes.json();
    assert.equal(quote.subtotal, 4550);
    assert.equal(quote.items[0].price, 550);
    assert.equal(quote.items[0].portionLabel, 'Full');
    assert.equal(quote.items[1].price, 1800);
    assert.equal(quote.items[1].portionLabel, 'Large');
    assert.equal(quote.items[2].price, 2200);
    assert.equal(quote.items[2].comboItems.length, 4);
  });

  it('composes and formats customer delivery addresses cleanly without duplicate segments', () => {
    const composed = composeFullAddress({
      houseNo: '#42, 2nd Cross',
      area: 'Ijur',
      city: 'Ramanagara',
      pincode: '562159',
      fullText: 'Ijur, Ramanagara, 562159',
    });
    assert.equal(composed, '#42, 2nd Cross, Ijur, Ramanagara, 562159');

    const noDup = composeFullAddress({
      houseNo: '#42, 2nd Cross',
      fullText: '#42, 2nd Cross, Ijur, Ramanagara',
    });
    assert.equal(noDup, '#42, 2nd Cross, Ijur, Ramanagara');

    const skippedPinned = composeFullAddress({
      houseNo: 'Pinned Doorstep',
      area: 'Old B.M. Road',
      city: 'Ramanagara',
      pincode: '562159',
    });
    assert.equal(skippedPinned, 'Old B.M. Road, Ramanagara, 562159');

    assert.equal(
      formatShortAddressDisplay({ houseNo: '#42, 2nd Cross', area: 'Ijur, Ramanagara' }),
      '#42, 2nd Cross, Ijur, Ramanagara'
    );
    assert.equal(
      formatShortAddressDisplay({ houseNo: 'Pinned Doorstep', area: 'Old B.M. Road' }),
      'Old B.M. Road'
    );
  });
});
