import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { createAdminToken } from '../api/_auth.js';
import {
  sendViaResend as apiSendViaResend,
  isResendTestEnv as apiIsResendTestEnv,
  buildWelcomeEmail as apiBuildWelcomeEmail,
  getResendConfig as apiGetResendConfig
} from '../api/_resend.js';
import {
  sendViaResend as cfSendViaResend,
  isResendTestEnv as cfIsResendTestEnv,
  buildWelcomeEmail as cfBuildWelcomeEmail,
  getResendConfig as cfGetResendConfig
} from '../functions/api/_resend.js';
import {
  verifyPushCustomerSession as apiVerifyPushCustomerSession,
  authorizePushSubscriptionBinding as apiAuthorizePushSubscriptionBinding
} from '../api/_webPush.js';
import {
  handleAccountDeletionRequest as apiHandleAccountDeletionRequest
} from '../api/_accountDeletion.js';

import worker from '../worker.js';
import { onRequest as cfMenuProxy } from '../functions/menu/[[path]].js';

import nodeAdminAuth from '../api/admin-auth.js';
import { onRequest as cfAdminAuth } from '../functions/api/admin-auth.js';
import nodeCustomerEmail from '../api/customer-email.js';
import { onRequest as cfCustomerEmail } from '../functions/api/customer-email.js';

import nodeR2Upload from '../api/r2-upload.js';
import { onRequest as cfR2Upload } from '../functions/api/r2-upload.js';
import nodeR2Delete from '../api/r2-delete.js';
import { onRequest as cfR2Delete } from '../functions/api/r2-delete.js';
import nodeR2List from '../api/r2-list.js';
import { onRequest as cfR2List } from '../functions/api/r2-list.js';
import nodeR2Image from '../api/r2-image.js';
import { onRequest as cfR2Image } from '../functions/api/r2-image.js';
import nodeR2Audio from '../api/r2-audio.js';
import { onRequest as cfR2Audio } from '../functions/api/r2-audio.js';
import nodeR2Video from '../api/r2-video.js';
import { onRequest as cfR2Video } from '../functions/api/r2-video.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_SECRET = 'phase4_audit_test_session_secret_32_characters_ok!';
const BASE_R2_ENV = {
  SESSION_SECRET: TEST_SECRET,
  ADMIN_SESSION_SECRET: TEST_SECRET,
  R2_ACCOUNT_ID: 'testaccountid1234',
  R2_HOST: 'testaccountid1234.r2.cloudflarestorage.com',
  R2_BUCKET_NAME: 'smm-test-bucket',
  R2_ACCESS_KEY_ID: 'test-access-key',
  R2_SECRET_ACCESS_KEY: 'test-secret-key',
  R2_REGION: 'auto',
  ALLOWED_ORIGINS: 'https://smmtaj-ramanagara.foodbliz.in'
};

function createNodeRes() {
  const headers = {};
  let statusCode = 200;
  let data = null;
  let rawChunks = [];
  return {
    headersSent: false,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    status(code) { statusCode = code; return this; },
    json(payload) {
      this.headersSent = true;
      data = payload;
      return this;
    },
    write(chunk) {
      this.headersSent = true;
      rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    },
    end(payload) {
      this.headersSent = true;
      if (payload !== undefined && payload !== null) {
        if (Buffer.isBuffer(payload) || typeof payload === 'string') {
          rawChunks.push(Buffer.isBuffer(payload) ? payload : Buffer.from(payload));
        }
        if (data === null) {
          if (typeof payload === 'string') {
            try { data = JSON.parse(payload); } catch { data = payload; }
          } else {
            data = payload;
          }
        }
      }
      return this;
    },
    get statusCode() { return statusCode; },
    set statusCode(code) { statusCode = code; },
    get data() { return data; },
    get bodyBuffer() { return Buffer.concat(rawChunks); },
    get headers() { return headers; }
  };
}

async function callNode(handler, {
  method = 'GET',
  url = '/api/test',
  query = undefined,
  headers = {},
  body = undefined,
  env = null,
  ip = '127.0.0.10'
} = {}) {
  const isRawBytes = Buffer.isBuffer(body) || body instanceof Uint8Array;
  const req = isRawBytes ? Readable.from([Buffer.from(body)]) : {};
  req.method = method;
  req.url = url;
  req.query = query || (() => {
    const u = new URL(url, 'https://smmtaj-ramanagara.foodbliz.in');
    return Object.fromEntries(u.searchParams.entries());
  })();
  req.headers = {
    host: 'smmtaj-ramanagara.foodbliz.in',
    origin: 'https://smmtaj-ramanagara.foodbliz.in',
    'x-forwarded-for': ip,
    ...headers
  };
  req.socket = { remoteAddress: ip };
  if (body !== undefined && !isRawBytes) req.body = body;
  if (env) req.__testEnv = env;
  const res = createNodeRes();
  await handler(req, res);
  return res;
}

async function callCf(onRequest, {
  method = 'GET',
  url = 'https://smmtaj-ramanagara.foodbliz.in/api/test',
  headers = {},
  body = undefined,
  env = {}
} = {}) {
  const fullUrl = url.startsWith('http') ? url : `https://smmtaj-ramanagara.foodbliz.in${url}`;
  const reqHeaders = new Headers({
    origin: 'https://smmtaj-ramanagara.foodbliz.in',
    'cf-connecting-ip': '127.0.0.10',
    ...headers
  });
  let rawBody;
  if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
    rawBody = typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array
      ? body
      : JSON.stringify(body);
    if (!reqHeaders.has('content-type') && typeof body === 'object' && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) {
      reqHeaders.set('content-type', 'application/json');
    }
  }
  const request = new Request(fullUrl, {
    method,
    headers: reqHeaders,
    ...(rawBody !== undefined ? { body: rawBody } : {})
  });
  const response = await onRequest({ request, env });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, headers: response.headers, data, text };
}

function signTestAdminToken(role = 'admin', env = BASE_R2_ENV) {
  const token = createAdminToken(undefined, role, env);
  assert.ok(token, 'Expected valid session token');
  return token;
}

function buildSignedRlCookie(payload, secret) {
  const dataB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', secret).update(dataB64).digest('base64url');
  return `taj_auth_rl=${dataB64}.${sigB64}`;
}

class DeferredQuery extends Promise {
  constructor(executorOrRunner, maybeState = null) {
    if (typeof executorOrRunner === 'function' && maybeState === null) {
      // Called internally by Promise.prototype.then -> creates derived Promise
      super(executorOrRunner);
      return;
    }
    const state = maybeState;
    super((resolve, reject) => {
      queueMicrotask(() => {
        if (state.executed) {
          resolve(state.lastResult);
          return;
        }
        state.executed = true;
        Promise.resolve().then(() => executorOrRunner()).then(resolve, reject);
      });
    });
    this._state = state;
    this._runner = executorOrRunner;
  }
}

function createOrderPushQuery(rows, table) {
  const filters = [];
  let orExpr = '';
  const state = { executed: false, lastResult: { data: [], error: null } };
  const exec = () => {
    if (table !== 'orders') return { data: [], error: null };
    return {
      data: rows.filter((row) => {
        const eqOk = filters.every((f) => row[f.col] === f.val);
        if (!eqOk) return false;
        if (!orExpr) return true;
        return orExpr.split(',').some((clause) => {
          const m = clause.trim().match(/^([^.]+)\.eq\.(.+)$/);
          return m ? String(row[m[1]] ?? '') === m[2] : false;
        });
      }),
      error: null
    };
  };
  const q = new DeferredQuery(exec, state);
  q.select = () => q;
  q.eq = (col, val) => { filters.push({ col, val }); return q; };
  q.or = (expr) => { orExpr = String(expr || ''); return q; };
  q.order = () => q;
  q.limit = () => q;
  q.maybeSingle = async () => {
    state.executed = true;
    const res = exec();
    state.lastResult = { data: res.data[0] || null, error: null };
    return state.lastResult;
  };
  return q;
}

describe('Phase 4 — Dual-API Parity & R2 / Email / Push / Account Deletion Security', () => {

  describe('1. Shared helper strict parity (api/_*.js === functions/api/_*.js)', () => {
    const sharedHelpers = [
      '_accountDeletion.js',
      '_auth.js',
      '_cashfree.js',
      '_codBlock.js',
      '_corners.js',
      '_dishDetails.js',
      '_maintenance.js',
      '_portions.js',
      '_resend.js',
      '_turnstile.js',
      '_webPush.js'
    ];

    for (const helper of sharedHelpers) {
      it(`${helper} has 0 line diffs between api/ and functions/api/`, () => {
        const nodeText = fs.readFileSync(path.join(ROOT_DIR, 'api', helper), 'utf8').replace(/\r\n/g, '\n');
        const cfText = fs.readFileSync(path.join(ROOT_DIR, 'functions', 'api', helper), 'utf8').replace(/\r\n/g, '\n');
        assert.equal(cfText, nodeText, `Parity drift detected in ${helper}`);
      });
    }
  });

  describe('2. /menu/* Edge Proxy Hardening (worker.js & functions/menu/[[path]].js)', () => {
    const baseWorkerEnv = {
      R2_PUBLIC_URL: 'https://media.example.com',
      ASSETS: { fetch: async () => new Response('SPA', { status: 200 }) }
    };

    const traversalAndDangerousPaths = [
      '/menu/dishes/..%2fsecret.jpg',
      '/menu/dishes/%2e%2e%2fsecret.jpg',
      '/menu/dishes/%252e%252e/secret.jpg',
      '/menu/dishes//evil.jpg',
      '/menu/dishes/.%2fevil.jpg',
      '/menu/dishes/%252e/evil.jpg',
      '/menu/dishes%5cevil.jpg',
      '/menu/payload.svg',
      '/menu/payload.html',
      '/menu/script.js',
      '/menu/feed.xml',
      '/menu/'
    ];

    it('blocks traversal, encoded dots, backslashes, empty paths, and SVG/HTML/JS extensions with 400 in worker.js and CF menu proxy', async () => {
      const origFetch = globalThis.fetch;
      let fetchCalled = false;
      globalThis.fetch = async () => {
        fetchCalled = true;
        return new Response('should-not-fetch', { status: 500 });
      };

      try {
        for (const p of traversalAndDangerousPaths) {
          const wRes = await worker.fetch(new Request(`https://smmtaj-ramanagara.foodbliz.in${p}`), baseWorkerEnv, {});
          assert.equal(wRes.status, 400, `worker.js expected 400 for ${p}, got ${wRes.status}`);

          const segments = p.replace(/^\/menu\/?/, '').split('/').filter(Boolean);
          const cfRes = await cfMenuProxy({
            request: new Request(`https://smmtaj-ramanagara.foodbliz.in${p}`),
            env: baseWorkerEnv,
            params: { path: segments },
            next: async () => new Response('SPA', { status: 200 })
          });
          assert.equal(cfRes.status, 400, `CF menu proxy expected 400 for ${p}, got ${cfRes.status}`);
        }
        assert.equal(fetchCalled, false, 'Upstream R2 fetch must not execute on blocked /menu/* paths');
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('rejects upstream SVG/HTML Content-Type (415) and enforces nosniff + sandbox CSP & stripped query on safe images', async () => {
      const origFetch = globalThis.fetch;
      const fetchedUrls = [];
      let mode = 'unsafe';
      globalThis.fetch = async (url) => {
        fetchedUrls.push(String(url));
        if (mode === 'unsafe') {
          return new Response('<svg onload=alert(1)>', {
            status: 200,
            headers: { 'content-type': 'image/svg+xml' }
          });
        }
        return new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), {
          status: 200,
          headers: { 'content-type': 'image/webp' }
        });
      };

      try {
        // Upstream active content-type must return 415
        mode = 'unsafe';
        const wUnsafe = await worker.fetch(
          new Request('https://smmtaj-ramanagara.foodbliz.in/menu/dishes/biryani.webp'),
          baseWorkerEnv,
          {}
        );
        assert.equal(wUnsafe.status, 415);

        const cfUnsafe = await cfMenuProxy({
          request: new Request('https://smmtaj-ramanagara.foodbliz.in/menu/dishes/biryani.webp'),
          env: baseWorkerEnv,
          params: { path: ['dishes', 'biryani.webp'] }
        });
        assert.equal(cfUnsafe.status, 415);

        // Safe image: stripped query string + hardened response headers
        mode = 'safe';
        fetchedUrls.length = 0;
        const wSafe = await worker.fetch(
          new Request('https://smmtaj-ramanagara.foodbliz.in/menu/dishes/biryani.webp?callback=evil'),
          baseWorkerEnv,
          {}
        );
        assert.equal(wSafe.status, 200);
        assert.equal(wSafe.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.equal(wSafe.headers.get('Content-Security-Policy'), "default-src 'none'; sandbox");

        const cfSafe = await cfMenuProxy({
          request: new Request('https://smmtaj-ramanagara.foodbliz.in/menu/dishes/biryani.webp?callback=evil'),
          env: baseWorkerEnv,
          params: { path: ['dishes', 'biryani.webp'] }
        });
        assert.equal(cfSafe.status, 200);
        assert.equal(cfSafe.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.equal(cfSafe.headers.get('Content-Security-Policy'), "default-src 'none'; sandbox");

        assert.deepEqual(fetchedUrls, [
          'https://media.example.com/menu/dishes/biryani.webp',
          'https://media.example.com/menu/dishes/biryani.webp'
        ]);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  describe('3. R2 Media & Admin Endpoint Security + Parity', () => {
    it('r2-list restricts prefix strictly to ALLOWED_LIST_PREFIXES on both Node and CF', async () => {
      const adminToken = await signTestAdminToken('admin');
      const authHeader = { authorization: `Bearer ${adminToken}` };

      for (const badPrefix of ['secrets/', '../menu/', 'private', '%2e%2e/']) {
        const nodeRes = await callNode(nodeR2List, {
          url: `/api/r2-list?prefix=${encodeURIComponent(badPrefix)}`,
          headers: authHeader,
          env: BASE_R2_ENV
        });
        assert.equal(nodeRes.statusCode, 400, `Node r2-list expected 400 for prefix=${badPrefix}`);

        const cfRes = await callCf(cfR2List, {
          url: `/api/r2-list?prefix=${encodeURIComponent(badPrefix)}`,
          headers: authHeader,
          env: BASE_R2_ENV
        });
        assert.equal(cfRes.status, 400, `CF r2-list expected 400 for prefix=${badPrefix}`);
      }
    });

    it('r2-delete rejects unauthenticated callers (401) and path traversal / encoded keys (400) on Node and CF', async () => {
      const nodeUnauth = await callNode(nodeR2Delete, {
        method: 'POST',
        body: { key: 'dishes/test.jpg' },
        env: BASE_R2_ENV
      });
      assert.equal(nodeUnauth.statusCode, 401);

      const cfUnauth = await callCf(cfR2Delete, {
        method: 'POST',
        body: { key: 'dishes/test.jpg' },
        env: BASE_R2_ENV
      });
      assert.equal(cfUnauth.status, 401);

      const adminToken = signTestAdminToken('admin');
      const badKeys = [
        'dishes/../secret.jpg',
        'dishes/%2e%2e/secret.jpg',
        'dishes/foo//bar.jpg',
        'dishes/./bar.jpg',
        'dishes/bad\\path.jpg',
        'dishes/.',
        'dishes/folder/'
      ];

      for (const key of badKeys) {
        const nodeRes = await callNode(nodeR2Delete, {
          method: 'POST',
          headers: { authorization: `Bearer ${adminToken}` },
          body: { key },
          env: BASE_R2_ENV
        });
        assert.equal(nodeRes.statusCode, 400, `Node r2-delete expected 400 for key=${key}`);

        const cfRes = await callCf(cfR2Delete, {
          method: 'POST',
          headers: { authorization: `Bearer ${adminToken}` },
          body: { key },
          env: BASE_R2_ENV
        });
        assert.equal(cfRes.status, 400, `CF r2-delete expected 400 for key=${key}`);
      }
    });

    it('r2-upload enforces 413 oversized payload guard and blocks dot-only filenames on Node and CF', async () => {
      const adminToken = await signTestAdminToken('admin');
      const authHeaders = {
        authorization: `Bearer ${adminToken}`,
        'content-type': 'image/png'
      };

      // Oversized content-length pre-check
      const nodeLarge = await callNode(nodeR2Upload, {
        method: 'POST',
        url: '/api/r2-upload?filename=dishes/big.png',
        headers: { ...authHeaders, 'content-length': String(12 * 1024 * 1024) },
        body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        env: BASE_R2_ENV
      });
      assert.equal(nodeLarge.statusCode, 413);

      const cfLarge = await callCf(cfR2Upload, {
        method: 'POST',
        url: '/api/r2-upload?filename=dishes/big.png',
        headers: { ...authHeaders, 'content-length': String(12 * 1024 * 1024) },
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        env: BASE_R2_ENV
      });
      assert.equal(cfLarge.status, 413);

      // Traversal, backslash, null-byte, and encoded traversal keys in x-key header rejected with 400 before R2 PUT
      const pngMagic = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
      for (const badName of ['..', 'dishes/..', 'menu/%2e%2e/x.png', 'dishes/foo%00bar.png', 'dishes\\bad.png']) {
        const nodeDot = await callNode(nodeR2Upload, {
          method: 'POST',
          url: '/api/r2-upload',
          headers: { ...authHeaders, 'x-key': badName },
          body: Buffer.from(pngMagic),
          env: BASE_R2_ENV
        });
        assert.equal(nodeDot.statusCode, 400, `Node r2-upload expected 400 for ${badName}`);

        const cfDot = await callCf(cfR2Upload, {
          method: 'POST',
          url: '/api/r2-upload',
          headers: { ...authHeaders, 'x-key': badName },
          body: pngMagic,
          env: BASE_R2_ENV
        });
        assert.equal(cfDot.status, 400, `CF r2-upload expected 400 for ${badName}`);
      }
    });

    it('r2-image blocks SVG/HTML/encoded traversal (400) and rejects upstream SVG/HTML MIME (415)', async () => {
      for (const badKey of ['dishes/xss.svg', 'dishes/page.html', 'dishes/%2e%2e/a.jpg', 'dishes/a//b.jpg', 'dishes/./b.jpg']) {
        const nodeRes = await callNode(nodeR2Image, {
          url: `/api/r2-image?key=${encodeURIComponent(badKey)}`,
          env: BASE_R2_ENV
        });
        assert.equal(nodeRes.statusCode, 400, `Node r2-image expected 400 for ${badKey}`);

        const cfRes = await callCf(cfR2Image, {
          url: `/api/r2-image?key=${encodeURIComponent(badKey)}`,
          env: BASE_R2_ENV
        });
        assert.equal(cfRes.status, 400, `CF r2-image expected 400 for ${badKey}`);
      }

      // CF r2-image active upstream Content-Type rejection (415) & CSP on safe image
      const origFetch = globalThis.fetch;
      try {
        globalThis.fetch = async () => new Response('<svg/>', {
          status: 200,
          headers: { 'content-type': 'image/svg+xml' }
        });
        const cfUnsafe = await callCf(cfR2Image, {
          url: '/api/r2-image?key=dishes/biryani.jpg',
          env: BASE_R2_ENV
        });
        assert.equal(cfUnsafe.status, 415);

        globalThis.fetch = async () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' }
        });
        const cfSafe = await callCf(cfR2Image, {
          url: '/api/r2-image?key=dishes/biryani.jpg',
          env: BASE_R2_ENV
        });
        assert.equal(cfSafe.status, 200);
        assert.equal(cfSafe.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.equal(cfSafe.headers.get('Content-Security-Policy'), "default-src 'none'; sandbox");
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('r2-audio and r2-video enforce traversal guards and safe media Content-Type + sandbox CSP', async () => {
      for (const badAudio of ['sounds/%2e%2e/a.mp3', 'sounds/a//b.mp3', 'sounds/./b.mp3']) {
        const nodeA = await callNode(nodeR2Audio, { url: `/api/r2-audio?key=${encodeURIComponent(badAudio)}`, env: BASE_R2_ENV });
        const cfA = await callCf(cfR2Audio, { url: `/api/r2-audio?key=${encodeURIComponent(badAudio)}`, env: BASE_R2_ENV });
        assert.equal(nodeA.statusCode, 400);
        assert.equal(cfA.status, 400);
      }

      for (const badVideo of ['videos/%2e%2e/a.mp4', 'videos/a//b.mp4', 'videos/./b.mp4', 'videos/a\\b.mp4', 'videos/xss.svg']) {
        const nodeV = await callNode(nodeR2Video, { url: `/api/r2-video?key=${encodeURIComponent(badVideo)}`, env: BASE_R2_ENV });
        const cfV = await callCf(cfR2Video, { url: `/api/r2-video?key=${encodeURIComponent(badVideo)}`, env: BASE_R2_ENV });
        assert.equal(nodeV.statusCode, 400, `Node r2-video expected 400 for ${badVideo}`);
        assert.equal(cfV.status, 400, `CF r2-video expected 400 for ${badVideo}`);
      }

      // Spoofed upstream text/html must be forced to audio/* / video/* with sandbox CSP on CF
      const origFetch = globalThis.fetch;
      try {
        globalThis.fetch = async () => new Response('<html>evil</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        });
        const cfAudioRes = await callCf(cfR2Audio, { url: '/api/r2-audio?key=sounds/bell.mp3', env: BASE_R2_ENV });
        assert.equal(cfAudioRes.status, 200);
        assert.equal(cfAudioRes.headers.get('Content-Type'), 'audio/mpeg');
        assert.equal(cfAudioRes.headers.get('Content-Security-Policy'), "default-src 'none'; sandbox");

        const cfVideoRes = await callCf(cfR2Video, { url: '/api/r2-video?key=videos/promo.webm', env: BASE_R2_ENV });
        assert.equal(cfVideoRes.status, 200);
        assert.equal(cfVideoRes.headers.get('Content-Type'), 'video/webm');
        assert.equal(cfVideoRes.headers.get('Content-Security-Policy'), "default-src 'none'; sandbox");
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  describe('4. Resend Email Header/URL Sanitization & customer-email Malformed JSON', () => {
    it('strips CR/LF/control chars from Resend subject, replyTo, from, and Idempotency-Key', async () => {
      let capturedHeaders = null;
      let capturedPayload = null;
      const mockFetch = async (_url, init) => {
        capturedHeaders = init.headers;
        capturedPayload = JSON.parse(init.body);
        return new Response(JSON.stringify({ id: 're_msg_1' }), { status: 200 });
      };

      const emailEnv = {
        RESEND_API_KEY: 're_test_key_123',
        RESEND_FROM_EMAIL: 'SMM Taj\r\nBcc: attacker@evil.com <orders@smmtajimperia.foodbliz.in>',
        RESEND_REPLY_TO: 'support@smmtajimperia.foodbliz.in\r\nBcc: leak@evil.com',
        RESEND_ORDER_UPDATES_URL: 'https://smmtaj-ramanagara.foodbliz.in',
        NODE_ENV: 'production'
      };

      for (const sendFn of [apiSendViaResend, cfSendViaResend]) {
        capturedHeaders = null;
        capturedPayload = null;
        const result = await sendFn({
          to: 'guest@gmail.com',
          subject: 'Order Ready\r\nBcc: spy@evil.com',
          html: '<p>Ready</p>',
          idempotencyKey: 'order-1\r\nX-Injected: yes',
          env: emailEnv,
          fetchFn: mockFetch,
          allowTestSend: true
        });
        assert.equal(result.success, true);
        assert.ok(!/[\r\n]/.test(capturedPayload.subject));
        assert.ok(!/[\r\n]/.test(capturedPayload.from));
        assert.ok(!/[\r\n]/.test(capturedPayload.reply_to));
        assert.ok(!/[\r\n]/.test(capturedHeaders['Idempotency-Key']));
      }
    });

    it('sanitizes javascript: / data: PUBLIC_APP_URL schemes in getResendConfig and built emails', () => {
      const badEnv = {
        PUBLIC_APP_URL: 'javascript:alert(document.domain)',
        NODE_ENV: 'test'
      };
      for (const [getCfg, isTest, buildWelcome] of [
        [apiGetResendConfig, apiIsResendTestEnv, apiBuildWelcomeEmail],
        [cfGetResendConfig, cfIsResendTestEnv, cfBuildWelcomeEmail]
      ]) {
        assert.equal(isTest(badEnv), true);
        const cfg = getCfg(badEnv);
        assert.equal(cfg.appUrl, 'https://smmtaj-ramanagara.foodbliz.in');
        const built = buildWelcome({
          customerName: 'Aarav',
          appUrl: 'javascript:alert(1)'
        });
        assert.ok(!built.html.includes('javascript:alert(1)'));
        assert.ok(built.html.includes('https://smmtaj-ramanagara.foodbliz.in'));
      }
    });

    it('customer-email returns 400 on malformed JSON in both Node and CF', async () => {
      const ownerToken = await signTestAdminToken('owner');
      const nodeRes = await callNode(nodeCustomerEmail, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'content-type': 'application/json'
        },
        body: '{invalid json',
        env: BASE_R2_ENV
      });
      assert.equal(nodeRes.statusCode, 400);

      const cfRes = await callCf(cfCustomerEmail, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'content-type': 'application/json'
        },
        body: '{invalid json',
        env: BASE_R2_ENV
      });
      assert.equal(cfRes.status, 400);
    });
  });

  describe('5. Web Push Production Session & user_id Order Ownership', () => {
    it('ignores __testSupabaseUser bypass when ENVIRONMENT=production', async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = async () => new Response(JSON.stringify({ message: 'invalid token' }), { status: 401 });
      const prodEnv = {
        ENVIRONMENT: 'production',
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'srv_key',
        __testSupabaseUser: { id: 'spoofed-user', email: 'spoof@gmail.com' }
      };

      try {
        const res = await apiVerifyPushCustomerSession('invalid.jwt.token', prodEnv);
        assert.equal(res.valid, false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('authorizes push binding when order ownership matches via orders.user_id without address_details.userId', async () => {
      const customerUserId = '99999999-aaaa-4444-bbbb-111111111111';
      const mockFetch = async (url) => {
        const u = String(url);
        if (u.includes('/auth/v1/user')) {
          return new Response(JSON.stringify({ id: customerUserId, email: 'guest@gmail.com' }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      };

      const orders = [
        {
          id: 'ORD-UID-ONLY-1',
          user_id: customerUserId,
          customer_phone: '+91 9876543210',
          customer_email: 'other@gmail.com',
          address_details: { line1: 'MG Road' }
        }
      ];
      const sb = {
        from(table) {
          return createOrderPushQuery(orders, table);
        }
      };

      const auth = await apiAuthorizePushSubscriptionBinding({
        orderId: 'ORD-UID-ONLY-1',
        customerPhone: '9876543210',
        accessToken: 'header.payload.signature',
        sb,
        fetchFn: mockFetch,
        env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'srv_key', NODE_ENV: 'test' }
      });
      assert.equal(auth.authorized, true);
      assert.equal(auth.orderId, 'ORD-UID-ONLY-1');
    });
  });

  describe('6. Account Deletion Unconfirmed-Email IDOR Protection', () => {
    it('does not delete or anonymize another user order matched only by unconfirmed JWT email', async () => {
      const attackerUid = '11111111-1111-4111-8111-111111111111';
      const victimUid = '22222222-2222-4222-8222-222222222222';
      const sharedEmail = 'victim@gmail.com';

      const orders = [
        { id: 'ORD-OWN', user_id: attackerUid, customer_email: sharedEmail, customer_phone: '9999900001', address_details: { recipientName: 'Attacker' } },
        { id: 'ORD-VICTIM', user_id: victimUid, customer_email: sharedEmail, customer_phone: '9999900002', address_details: { recipientName: 'Victim' } }
      ];
      const addresses = [
        { id: 'ADDR-OWN', user_id: attackerUid },
        { id: 'ADDR-VICTIM', user_id: victimUid }
      ];
      const authUsers = [
        {
          id: attackerUid,
          email: sharedEmail,
          email_confirmed_at: null,
          confirmed_at: null,
          phone: null,
          phone_confirmed_at: null
        }
      ];
      let deletedAuthUid = null;

      const origFetch = globalThis.fetch;
      globalThis.fetch = async (input, init = {}) => {
        const rawUrl = typeof input === 'string' ? input : input.url;
        const urlObj = new URL(rawUrl);
        const pathname = urlObj.pathname;
        const method = String(init.method || (typeof input === 'object' && input.method) || 'GET').toUpperCase();
        const bodyText = typeof init.body === 'string' ? init.body : '';
        const parsedBody = bodyText ? (() => { try { return JSON.parse(bodyText); } catch { return {}; } })() : {};

        if (pathname === '/auth/v1/user' && method === 'GET') {
          return new Response(JSON.stringify(authUsers[0]), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (pathname === '/auth/v1/admin/users' && method === 'GET') {
          return new Response(JSON.stringify({ users: authUsers, aud: 'authenticated', total: authUsers.length, lastPage: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (pathname.startsWith('/auth/v1/admin/users/') && method === 'DELETE') {
          deletedAuthUid = decodeURIComponent(pathname.slice('/auth/v1/admin/users/'.length));
          return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (pathname === '/auth/v1/logout') {
          return new Response(null, { status: 204 });
        }
        if (pathname.startsWith('/rest/v1/')) {
          const table = pathname.slice('/rest/v1/'.length);
          const rows = table === 'orders' ? orders : table === 'user_addresses' ? addresses : [];
          const filters = [];
          for (const [col, expr] of urlObj.searchParams.entries()) {
            if (col === 'select' || col === 'limit' || col === 'order') continue;
            const dot = expr.indexOf('.');
            if (dot === -1) continue;
            filters.push({ col, op: expr.slice(0, dot), val: expr.slice(dot + 1) });
          }
          const matched = rows.filter((r) => filters.every(({ col, op, val }) => {
            if (op === 'eq') return String(r[col] ?? '') === String(val);
            if (op === 'ilike') return String(r[col] ?? '').toLowerCase() === val.replace(/%/g, '').toLowerCase();
            return true;
          }));
          if (method === 'PATCH') {
            for (const row of matched) Object.assign(row, parsedBody);
            return new Response(JSON.stringify(matched), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (method === 'DELETE') {
            for (let i = rows.length - 1; i >= 0; i -= 1) {
              if (matched.includes(rows[i])) rows.splice(i, 1);
            }
            return new Response(JSON.stringify(matched), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (method === 'POST') {
            return new Response(JSON.stringify([]), { status: 201, headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(JSON.stringify(matched), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      };

      try {
        const result = await apiHandleAccountDeletionRequest({
          method: 'POST',
          headers: {
            authorization: 'Bearer attacker-jwt-token',
            'x-forwarded-for': '127.0.0.55',
            origin: 'https://smmtaj-ramanagara.foodbliz.in'
          },
          body: {
            action: 'delete_authenticated',
            confirm: true
          },
          env: {
            SUPABASE_URL: 'https://mockproject.supabase.co',
            SUPABASE_SERVICE_ROLE_KEY: 'mock-srv-key',
            SESSION_SECRET: TEST_SECRET,
            NODE_ENV: 'test',
            ALLOWED_ORIGINS: 'https://smmtaj-ramanagara.foodbliz.in'
          }
        });

        assert.equal(result.status, 200);
        assert.equal(deletedAuthUid, attackerUid);
        assert.equal(orders.find((o) => o.id === 'ORD-OWN')?.customer_phone, null);
        assert.equal(orders.find((o) => o.id === 'ORD-OWN')?.customer_name, 'Deleted Customer');
        assert.equal(orders.find((o) => o.id === 'ORD-OWN')?.customer_email, null);
        assert.equal(orders.find((o) => o.id === 'ORD-VICTIM')?.customer_phone, '9999900002');
        assert.equal(orders.find((o) => o.id === 'ORD-VICTIM')?.customer_email, sharedEmail);
        assert.equal(addresses.some((a) => a.id === 'ADDR-OWN'), false);
        assert.equal(addresses.some((a) => a.id === 'ADDR-VICTIM'), true);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  describe('7. admin-auth Cookie Lockout Persistence & Dual-API 429/401 Parity', () => {
    it('preserves active cookie lockedUntil > now and returns 429 + Retry-After on both Node and CF', async () => {
      const testEnv = {
        ADMIN_PIN: '987654',
        SESSION_SECRET: TEST_SECRET,
        ADMIN_SESSION_SECRET: TEST_SECRET,
        ALLOWED_ORIGINS: 'https://smmtaj-ramanagara.foodbliz.in',
        NODE_ENV: 'test'
      };

      const futureLockMs = Date.now() + 120_000;
      const lockedCookie = buildSignedRlCookie(
        { ip: '198.51.100.77', count: 5, resetTime: futureLockMs, lockedUntil: futureLockMs },
        TEST_SECRET
      );

      // Even submitting the CORRECT PIN while locked out must return 429
      const nodeRes = await callNode(nodeAdminAuth, {
        method: 'POST',
        url: '/api/admin-auth',
        ip: '198.51.100.77',
        headers: {
          cookie: lockedCookie,
          'cf-connecting-ip': '198.51.100.77',
          'content-type': 'application/json'
        },
        body: { pin: '987654' },
        env: testEnv
      });
      assert.equal(nodeRes.statusCode, 429);
      assert.equal(nodeRes.data.lockedOut, true);
      assert.ok(nodeRes.data.retryAfterSeconds > 0);
      assert.ok(Number(nodeRes.headers['retry-after']) > 0);

      const cfRes = await callCf(cfAdminAuth, {
        method: 'POST',
        url: '/api/admin-auth',
        headers: {
          cookie: buildSignedRlCookie(
            { ip: '198.51.100.78', count: 5, resetTime: futureLockMs, lockedUntil: futureLockMs },
            TEST_SECRET
          ),
          'cf-connecting-ip': '198.51.100.78',
          'content-type': 'application/json'
        },
        body: { pin: '987654' },
        env: testEnv
      });
      assert.equal(cfRes.status, 429);
      assert.equal(cfRes.data.lockedOut, true);
      assert.ok(cfRes.data.retryAfterSeconds > 0);
      assert.ok(Number(cfRes.headers.get('retry-after')) > 0);
    });

    it('returns matching 401 remainingAttempts + lockedOut:false on wrong passcode in Node and CF', async () => {
      const testEnv = {
        ADMIN_PIN: '987654',
        SESSION_SECRET: TEST_SECRET,
        ADMIN_SESSION_SECRET: TEST_SECRET,
        ALLOWED_ORIGINS: 'https://smmtaj-ramanagara.foodbliz.in',
        NODE_ENV: 'test'
      };

      const nodeRes = await callNode(nodeAdminAuth, {
        method: 'POST',
        url: '/api/admin-auth',
        ip: '198.51.100.81',
        headers: { 'cf-connecting-ip': '198.51.100.81', 'content-type': 'application/json' },
        body: { pin: '000000' },
        env: testEnv
      });
      assert.equal(nodeRes.statusCode, 401);
      assert.equal(nodeRes.data.remainingAttempts, 4);
      assert.equal(nodeRes.data.lockedOut, false);

      const cfRes = await callCf(cfAdminAuth, {
        method: 'POST',
        url: '/api/admin-auth',
        headers: { 'cf-connecting-ip': '198.51.100.82', 'content-type': 'application/json' },
        body: { pin: '000000' },
        env: testEnv
      });
      assert.equal(cfRes.status, 401);
      assert.equal(cfRes.data.remainingAttempts, 4);
      assert.equal(cfRes.data.lockedOut, false);
    });
  });

});
