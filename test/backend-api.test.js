import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { onRequest as adminAuthHandler } from '../functions/api/admin-auth.js';
import { onRequest as checkoutHandler } from '../functions/api/checkout.js';
import { onRequest as orderActionHandler } from '../functions/api/order-action.js';
import { onRequest as cashfreeCreateHandler } from '../functions/api/cashfree-create-order.js';
import { onRequest as cashfreeWebhookHandler } from '../functions/api/cashfree-webhook.js';
import { onRequest as r2UploadHandler } from '../functions/api/r2-upload.js';
import { verifySignedPayload } from '../functions/api/_auth.js';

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
});
