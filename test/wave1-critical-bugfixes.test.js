import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAdminToken } from '../api/_auth.js';
import { createAdminToken as createCfAdminToken } from '../functions/api/_auth.js';
import nodeCashfreePayoutHandler from '../api/cashfree-payout.js';
import { onRequest as cfCashfreePayoutHandler } from '../functions/api/cashfree-payout.js';
import { recordVerifiedCashfreePayoutWebhook as nodeRecordPayoutWebhook } from '../api/_cashfree.js';
import { recordVerifiedCashfreePayoutWebhook as cfRecordPayoutWebhook } from '../functions/api/_cashfree.js';
import { dataService } from '../dataService.js';
import {
  loadPendingOnlineOrderDraft,
  savePendingOnlineOrderDraft,
  clearPendingOnlineOrderDraft,
  launchCashfreeCheckout
} from '../src/services/dataService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

function createMockReqRes({ method = 'POST', headers = {}, body = {}, sb = null, fetchFn = null } = {}) {
  let statusCode = 200;
  let responseData = null;
  const responseHeaders = {};
  const req = {
    method,
    headers: { ...headers },
    body,
    ...(sb ? { sb } : {}),
    ...(fetchFn ? { _fetchFn: fetchFn } : {})
  };
  const res = {
    setHeader(k, v) { responseHeaders[k.toLowerCase()] = v; return this; },
    status(c) { statusCode = c; return this; },
    json(d) { responseData = d; return this; },
    end() { return this; },
    get statusCode() { return statusCode; },
    get data() { return responseData; }
  };
  return { req, res };
}

describe('PHASE 2 WAVE 1 CRITICAL BUG FIXES (BUG-001, 002, 003, 004, 009, 010, 012)', () => {
  test('BUG-001: React storefront resets checkout submit/Turnstile state and forces online payment recovery on pageshow bfcache restore', () => {
    const appJsx = readProjectFile('src/App.jsx');
    const cartJsx = readProjectFile('src/components/CartPage.jsx');
    const storefrontDs = readProjectFile('src/services/dataService.js');

    assert.match(storefrontDs, /export const PENDING_ONLINE_ORDER_KEY = 'smm_pending_online_order'/);
    assert.match(storefrontDs, /export function resetTurnstileChallenge\(\)/);

    assert.match(
      cartJsx,
      /window\.addEventListener\('pageshow',\s*handlePageShow\)/
    );
    assert.match(
      cartJsx,
      /if \(evt\?\.persisted \|\| placingOrderRef\.current \|\| redirectingToPaymentRef\.current\) \{[\s\S]*?placingOrderRef\.current = false;[\s\S]*?redirectingToPaymentRef\.current = false;[\s\S]*?setPlacingOrder\(false\);[\s\S]*?resetTurnstileChallenge\(\);/
    );

    assert.match(appJsx, /const recoverPendingOnlinePaymentIfAny = useCallback\(/);
    assert.match(
      appJsx,
      /const onPageShow = \(evt\) => \{[\s\S]*?forceOnlineRecoveryPollerRef\.current = true;[\s\S]*?recoverPendingOnlinePaymentIfAny\(\{ force: true, startPollerIfPending: true \}\);[\s\S]*?\};/
    );

    // Runtime check on pending draft helpers
    const origWindow = globalThis.window;
    const sMap = new Map();
    const lMap = new Map();
    globalThis.window = {
      sessionStorage: {
        getItem: (k) => sMap.get(k) || null,
        setItem: (k, v) => sMap.set(k, String(v)),
        removeItem: (k) => sMap.delete(k)
      },
      localStorage: {
        getItem: (k) => lMap.get(k) || null,
        setItem: (k, v) => lMap.set(k, String(v)),
        removeItem: (k) => lMap.delete(k)
      }
    };
    try {
      const now = Date.now();
      savePendingOnlineOrderDraft({
        id: '#TAJ-555111',
        cfOrderId: 'cf_test_555',
        trackingToken: 'tok_555',
        createdAt: now
      });
      const loaded = loadPendingOnlineOrderDraft();
      assert.ok(loaded && loaded.draft, 'Pending draft must load back');
      assert.strictEqual(loaded.draft.id, '#TAJ-555111');
      assert.strictEqual(loaded.draft.cfOrderId, 'cf_test_555');

      clearPendingOnlineOrderDraft();
      assert.strictEqual(loadPendingOnlineOrderDraft(), null, 'Cleared pending draft must be null');
    } finally {
      globalThis.window = origWindow;
    }
  });

  test('BUG-002: React storefront prevents duplicate #TAJ- creation during active recovery and starts poller on non-terminal cfResult.error', async () => {
    const appJsx = readProjectFile('src/App.jsx');
    const cartJsx = readProjectFile('src/components/CartPage.jsx');

    assert.match(
      cartJsx,
      /Prevent creating a second #TAJ- order while a non-terminal Cashfree payment is still verifying\/recovering/
    );
    assert.match(
      cartJsx,
      /if \(isRecoveryTimerActive \|\| \(existingPendingMeta\?\.draft && existingPendingMeta\.ageMs < 90000\)\) \{[\s\S]*?verifyCashfreePayment\([\s\S]*?preVerifyData\?\.paid[\s\S]*?onStartOnlinePaymentPoller\?\.\(/
    );
    assert.match(
      cartJsx,
      /if \(cfResult && cfResult\.error\) \{[\s\S]*?verifyCashfreePayment\([\s\S]*?onStartOnlinePaymentPoller\?\.\(pendingDraft,\s*cfRes\.orderId,\s*cfRes\.cfOrderId/
    );
    assert.match(appJsx, /const startOnlinePaymentRecoveryPoller = useCallback\(/);
    assert.match(appJsx, /const timer = setInterval\(async \(\) => \{[\s\S]*?verifyCashfreePayment\(/);

    // Runtime verification: launchCashfreeCheckout returns SDK result instead of swallowing error/redirect
    const origWindow = globalThis.window;
    globalThis.window = {
      Cashfree: () => ({
        checkout: async () => ({ error: { message: 'Modal closed by user' } })
      })
    };
    try {
      const cfRes = await launchCashfreeCheckout({
        paymentSessionId: 'session_wave1_test',
        env: 'TEST'
      });
      assert.deepStrictEqual(cfRes, { error: { message: 'Modal closed by user' } });
    } finally {
      globalThis.window = origWindow;
    }
  });

  test('BUG-003: corner.js acknowledges and stops alarms strictly AFTER cornerOrderAction succeeds, and re-evaluates alarms on failure', () => {
    const cornerJs = readProjectFile('corner.js');

    const rejectBlockMatch = cornerJs.match(/grid\.querySelectorAll\('\.corner-confirm-reject-btn\[data-order-id\]'\)\.forEach\(btn => \{[\s\S]*?\n  \}\);/);
    assert.ok(rejectBlockMatch, 'Reject button block must exist in corner.js');
    const rejectBlock = rejectBlockMatch[0];
    const rejectActionIdx = rejectBlock.indexOf('await dataService.cornerOrderAction(');
    const rejectAckIdx = rejectBlock.indexOf('acknowledgeOrderAlarmLocallyAndNative(');
    assert.ok(rejectActionIdx > 0 && rejectAckIdx > rejectActionIdx, 'Reject alarm ack must occur strictly AFTER cornerOrderAction succeeds');
    assert.match(rejectBlock, /catch\s*\(err\)\s*\{[\s\S]*?checkCornerAlarm\(getScopedOrders\(\)\)/);

    const actionBlockMatch = cornerJs.match(/grid\.querySelectorAll\('\.corner-action-btn\[data-order-id\]'\)\.forEach\(btn => \{[\s\S]*?\n  \}\);/);
    assert.ok(actionBlockMatch, 'Action button block must exist in corner.js');
    const actionBlock = actionBlockMatch[0];
    const statusActionIdx = actionBlock.indexOf('await dataService.cornerOrderAction(');
    const statusAckIdx = actionBlock.indexOf('acknowledgeOrderAlarmLocallyAndNative(');
    assert.ok(statusActionIdx > 0 && statusAckIdx > statusActionIdx, 'Accept/Ready alarm ack must occur strictly AFTER cornerOrderAction succeeds');
    assert.match(actionBlock, /catch\s*\(err\)\s*\{[\s\S]*?checkCornerAlarm\(getScopedOrders\(\)\)/);
  });

  test('BUG-004a: Dual-API cashfree-payout clamps settledUntilTs and failure webhook restores prior shift payout instead of zeroing all shift payouts', async () => {
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = 'wave1_test_session_secret_32_characters!';

    try {
      const ownerToken = createAdminToken(3600000, 'owner');
      const cfOwnerToken = createCfAdminToken(3600000, 'owner', { SESSION_SECRET: process.env.SESSION_SECRET });

      const now = Date.now();
      const t1PrevPaid = now - 3 * 3600 * 1000; // ₹400 settled earlier today
      const t2Cutoff = now - 10 * 60 * 1000;    // ₹550 batch cutoff before confirm dialog

      // Build a stateful mock Supabase supporting riders + riders_roster snapshots
      const makeStatefulSb = (initialRider) => {
        const riderState = { ...initialRider };
        const settingsRows = {};
        return {
          riderState,
          from(table) {
            if (table === 'store_settings') {
              let eqId = null;
              return {
                select() { return this; },
                in() {
                  return Promise.resolve({
                    data: [{ id: 'restaurant_config', settings: { payoutConfig: { minCashfreeUpiPayout: 500 } } }],
                    error: null
                  });
                },
                eq(_col, val) { eqId = val; return this; },
                maybeSingle() {
                  return Promise.resolve({ data: settingsRows[eqId] ? { settings: settingsRows[eqId] } : null, error: null });
                },
                upsert(payload) {
                  settingsRows[payload.id] = payload.settings;
                  return Promise.resolve({ data: [payload], error: null });
                }
              };
            }
            if (table === 'riders') {
              let mode = 'select';
              let pendingPatch = null;
              let filterPin = null;
              let casOr = null;
              const exec = () => {
                if (mode === 'update') {
                  if (filterPin && filterPin !== riderState.pin) {
                    return Promise.resolve({ data: [], error: null });
                  }
                  if (casOr && casOr.includes('payout_paid_at.eq.')) {
                    const expected = Number(casOr.split('payout_paid_at.eq.')[1]);
                    if ((Number(riderState.payout_paid_at) || 0) !== expected) {
                      return Promise.resolve({ data: [], error: null });
                    }
                  }
                  Object.assign(riderState, pendingPatch);
                  return Promise.resolve({ data: [{ ...riderState }], error: null });
                }
                return Promise.resolve({ data: { ...riderState }, error: null });
              };
              const chain = {
                select() { return this; },
                eq(col, val) { if (col === 'pin') filterPin = val; return this; },
                or(expr) { casOr = expr; return this; },
                maybeSingle() { return exec(); },
                update(patch) {
                  mode = 'update';
                  pendingPatch = patch;
                  return this;
                },
                then(resolve, reject) { return exec().then(resolve, reject); }
              };
              return chain;
            }
            return { select() { return this; }, eq() { return this; } };
          }
        };
      };

      // Test Node & CF Dual-API parity on settledUntilTs + multi-payout webhook rollback
      for (const [label, handler, isCf] of [
        ['Node', nodeCashfreePayoutHandler, false],
        ['Cloudflare', cfCashfreePayoutHandler, true]
      ]) {
        const sb = makeStatefulSb({
          pin: '2233',
          name: 'Zabi',
          upi_vpa: 'zabi@ybl',
          payout_paid_at: t1PrevPaid,
          payout_amount_paid: 400,
          payout_method_pref: 'cash'
        });
        const tid = `payout_2233_wave1_${label.toLowerCase()}_${Date.now()}`;

        let payoutResData;
        if (!isCf) {
          const { req, res } = createMockReqRes({
            headers: { authorization: `Bearer ${ownerToken}` },
            body: {
              riderPin: '2233',
              amount: 550,
              transferId: tid,
              expectedLastPaidAt: t1PrevPaid,
              settledUntilTs: t2Cutoff
            },
            sb
          });
          await handler(req, res);
          assert.strictEqual(res.statusCode, 200, `${label} payout must return 200`);
          payoutResData = res.data;
        } else {
          const cfRes = await handler({
            request: new Request('https://smmtaj.com/api/cashfree-payout', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', authorization: `Bearer ${cfOwnerToken}` },
              body: JSON.stringify({
                riderPin: '2233',
                amount: 550,
                transferId: tid,
                expectedLastPaidAt: t1PrevPaid,
                settledUntilTs: t2Cutoff
              })
            }),
            env: { NODE_ENV: 'test', SESSION_SECRET: process.env.SESSION_SECRET },
            sb
          });
          assert.strictEqual(cfRes.status, 200, `${label} payout must return 200`);
          payoutResData = await cfRes.json();
        }

        assert.strictEqual(payoutResData.paidAt, t2Cutoff, `${label} must clamp server payout_paid_at to settledUntilTs`);
        assert.strictEqual(payoutResData.serverSaved, true);
        assert.strictEqual(sb.riderState.payout_paid_at, t2Cutoff);
        assert.strictEqual(sb.riderState.payout_amount_paid, 950, `${label} must accumulate shift paid amount (400 + 550)`);

        // Deliver TRANSFER_FAILED webhook for batch 2 (550) and verify ₹400 batch 1 + T1 stay intact
        const webhookFn = isCf ? cfRecordPayoutWebhook : nodeRecordPayoutWebhook;
        const hookRes = await webhookFn({
          transferId: tid,
          transferStatus: 'FAILED',
          amount: 550,
          sb
        });
        assert.strictEqual(hookRes.updated, true);
        assert.strictEqual(sb.riderState.payout_paid_at, t1PrevPaid, `${label} failure webhook must restore previous payout_paid_at (T1)`);
        assert.strictEqual(sb.riderState.payout_amount_paid, 400, `${label} failure webhook must subtract only failed 550, preserving earlier 400`);
        assert.strictEqual(sb.riderState.payout_method_pref, 'cash', `${label} must restore prior payout_method_pref`);

        // Replay of the same TRANSFER_FAILED webhook must be idempotent (must not subtract 550 twice)
        const replayRes = await webhookFn({
          transferId: tid,
          transferStatus: 'FAILED',
          amount: 550,
          sb
        });
        assert.strictEqual(replayRes.updated, false);
        assert.strictEqual(replayRes.idempotent, true);
        assert.strictEqual(sb.riderState.payout_amount_paid, 400, 'Replay webhook must not subtract failed transfer twice');
      }

      // Check owner.js & dataService.js wiring for Cashfree payout snapshot/rollback
      const ownerJs = readProjectFile('owner.js');
      assert.match(ownerJs, /cashfreeSnapshotCutoffTs = getRiderMaxCompletedOrderTs\(pin\)/);
      assert.match(ownerJs, /settledUntilTs:\s*cashfreeSnapshotCutoffTs/);
      assert.match(ownerJs, /prePersistedPaidAt:/);
      assert.match(ownerJs, /rollbackLocalRiderPayout\(pin,\s*prevPayoutSnapshot,\s*optimisticPaidAt\)/);
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  test('BUG-009: TrackOrderModal shows #tracker-loading-state during deep-link/notification sync and falls back to #tracker-empty-state when unmatched', () => {
    const appJsx = readProjectFile('src/App.jsx');
    const trackerJsx = readProjectFile('src/components/TrackOrderModal.jsx');

    assert.match(appJsx, /const \[trackingDeepLinkLoading, setTrackingDeepLinkLoading\] = useState\(false\)/);
    assert.match(appJsx, /const triggerDeepLinkTrackerSync = \(\) => \{[\s\S]*?setTrackingDeepLinkLoading\(true\)[\s\S]*?refreshTrackedOrders\(\)/);
    assert.match(appJsx, /<TrackOrderModal[\s\S]*?loading=\{trackingDeepLinkLoading \|\| ordersLoading\}/);

    assert.match(trackerJsx, /loading = false,/);
    assert.match(trackerJsx, /id="tracker-loading-state"/);
    assert.match(
      trackerJsx,
      /\{!currentOrder \? \([\s\S]*?loading \? \([\s\S]*?id="tracker-loading-state"[\s\S]*?Loading your live order\.\.\.[\s\S]*?\) : \([\s\S]*?id="tracker-empty-state"/
    );
  });

  test('BUG-010: syncOfflinePendingOrders transitions permanently rejected (400/401/403/409/expired) offline orders to cancelled and notifies customer', async () => {
    const storage = new Map();
    const sStorage = new Map();
    const origLocal = globalThis.localStorage;
    const origSession = globalThis.sessionStorage;
    const origWindow = globalThis.window;
    const origFetch = globalThis.fetch;

    globalThis.localStorage = {
      getItem: (k) => storage.get(k) || null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      clear: () => storage.clear()
    };
    globalThis.sessionStorage = {
      getItem: (k) => sStorage.get(k) || null,
      setItem: (k, v) => sStorage.set(k, String(v)),
      removeItem: (k) => sStorage.delete(k),
      clear: () => sStorage.clear()
    };
    const toasts = [];
    const eventTarget = new EventTarget();
    globalThis.window = {
      dispatchEvent: (e) => eventTarget.dispatchEvent(e),
      addEventListener: (t, fn) => eventTarget.addEventListener(t, fn),
      removeEventListener: (t, fn) => eventTarget.removeEventListener(t, fn),
      showToast: (msg, type) => toasts.push({ msg, type })
    };

    try {
      dataService.saveOrders([
        {
          id: '#TAJ-OFF-400',
          status: 'accepted',
          statusLabel: 'Accepted',
          stepIndex: 0,
          pendingRemoteSync: true,
          checkoutSignature: 'expired_token_123',
          createdAt: Date.now() - 20 * 60 * 1000
        }
      ]);

      globalThis.fetch = async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: 'Checkout token expired (15m limit)' })
      });

      await dataService.syncOfflinePendingOrders();

      const afterOrders = dataService.getOrders();
      const target = afterOrders.find(o => o.id === '#TAJ-OFF-400');
      assert.ok(target, 'Offline order record should remain visible as cancelled in local list');
      assert.strictEqual(target.status, 'cancelled', 'Rejected offline order must become cancelled, never remain phantom accepted');
      assert.strictEqual(target.stepIndex, -1);
      assert.strictEqual(target.pendingRemoteSync, undefined);
      assert.ok(String(target.syncFailedReason || '').includes('expired'), 'Must preserve clear failure reason');
      assert.ok(toasts.length > 0 && toasts[0].type === 'error', 'Must alert customer via showToast when offline order is rejected');
    } finally {
      dataService.teardownRealtime?.();
      globalThis.localStorage = origLocal;
      globalThis.sessionStorage = origSession;
      globalThis.window = origWindow;
      globalThis.fetch = origFetch;
    }
  });

  test('BUG-012: getKitchenAlarmAudio /api/r2-audio onerror fallback triggers .play().catch() after .load() when not explicitly stopped', async () => {
    const origWindow = globalThis.window;
    const origAudio = globalThis.Audio;

    const audioActions = [];
    class MockAudio {
      constructor(src) {
        this.src = src;
        this.loop = false;
        this.preload = '';
        this.paused = true;
        this.currentTime = 0;
        this.onerror = null;
        this.onplay = null;
      }
      load() { audioActions.push(['load', this.src]); }
      play() {
        audioActions.push(['play', this.src]);
        return Promise.reject(new Error('Autoplay blocked'));
      }
      pause() { audioActions.push(['pause', this.src]); this.paused = true; }
    }

    globalThis.window = {
      addEventListener() {},
      removeEventListener() {}
    };
    globalThis.Audio = MockAudio;

    try {
      const notifMod = await import(`../notificationService.js?wave1audio=${Date.now()}`);
      const audio = notifMod.getKitchenAlarmAudio();
      assert.ok(audio, 'Audio instance must be created');
      assert.strictEqual(audio.src, '/audio/kitchen-alarm.mp3');

      // Trigger fallback when /audio/kitchen-alarm.mp3 fails to load
      audio.onerror();
      assert.strictEqual(audio.src, '/api/r2-audio');
      assert.deepStrictEqual(audioActions, [
        ['load', '/api/r2-audio'],
        ['play', '/api/r2-audio']
      ]);

      // Verify explicit stop suppresses unwanted playback on subsequent load error
      audioActions.length = 0;
      audio.src = '/audio/kitchen-alarm.mp3';
      notifMod.stopKitchenAlarmAudio();
      audio.onerror();
      assert.deepStrictEqual(audioActions, [
        ['pause', '/audio/kitchen-alarm.mp3'],
        ['load', '/api/r2-audio']
      ]);
    } finally {
      globalThis.window = origWindow;
      globalThis.Audio = origAudio;
    }
  });
});
