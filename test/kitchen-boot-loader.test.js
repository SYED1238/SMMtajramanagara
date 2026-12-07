import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) {
          set.delete(c);
          return false;
        }
        set.add(c);
        return true;
      }
      if (force) set.add(c);
      else set.delete(c);
      return Boolean(force);
    },
    contains: (c) => set.has(c)
  };
}

function makeEl(attrs = {}, classes = []) {
  const el = {
    ...attrs,
    classList: createClassList(classes),
    children: [],
    textContent: '',
    style: {},
    _listeners: {},
    removeAttribute: () => {},
    getAttribute: (name) => {
      if (name === 'data-key') return el.dataset?.key ?? null;
      if (name === 'data-action') return el.dataset?.action ?? null;
      return null;
    },
    addEventListener: (ev, fn) => {
      if (!el._listeners[ev]) el._listeners[ev] = [];
      el._listeners[ev].push(fn);
    },
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.ios-dot' ? el.children.filter((c) => c.classList.contains('ios-dot')) : []),
    closest: (sel) => {
      if (!sel) return null;
      if (sel.includes('ios-key') && (el.dataset?.key !== undefined || el.dataset?.action !== undefined)) {
        return el;
      }
      return null;
    }
  };
  return el;
}

test('Kitchen WebGL Particle Sphere & Hairline Boot Loader', async (t) => {
  await t.test('1. passcodeLockService exposes verifying state while awaiting onVerify and fires onSuccess smoothly', async () => {
    const { initIosPasscodeLock } = await import('../passcodeLockService.js');
    const origWin = globalThis.window;
    globalThis.window = new EventTarget();

    try {
      const overlayEl = makeEl();
      const dotsEl = makeEl();
      for (let i = 0; i < 4; i++) dotsEl.children.push(makeEl({}, ['ios-dot']));
      const keypadEl = makeEl();
      const subtitleEl = makeEl();
      subtitleEl.textContent = 'Enter your 4-digit master passcode';

      let resolveVerify;
      let successCount = 0;
      initIosPasscodeLock({
        overlayEl,
        dotsEl,
        keypadEl,
        subtitleEl,
        verifyingLabel: 'Verifying kitchen PIN...',
        onVerify: () => new Promise((res) => { resolveVerify = res; }),
        onSuccess: () => { successCount += 1; }
      });

      const clickKey = (d) => {
        const evt = { target: makeEl({ dataset: { key: d } }) };
        for (const fn of keypadEl._listeners.click || []) fn(evt);
      };

      ['8', '8', '9', '9'].forEach(clickKey);
      assert.equal(dotsEl.classList.contains('verifying'), true);
      assert.equal(subtitleEl.classList.contains('verifying'), true);
      assert.equal(subtitleEl.textContent, 'Verifying kitchen PIN...');

      resolveVerify(true);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(dotsEl.classList.contains('verifying'), false);
      assert.equal(dotsEl.classList.contains('success'), true);
      assert.equal(subtitleEl.textContent, 'Passcode Verified');

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(successCount, 1);
      assert.equal(overlayEl.classList.contains('unlocked'), true);
      assert.equal(overlayEl.style.display, 'none');
    } finally {
      if (origWin === undefined) delete globalThis.window;
      else globalThis.window = origWin;
    }
  });

  await t.test('2. createKitchenParticleRenderer supports start, update, resize, stop, and destroy cleanly with 2D fallback', async () => {
    const { createKitchenParticleRenderer } = await import('../kitchenParticleLoader.js');
    const drawCalls = { arc: 0, clearRect: 0 };
    const mockCtx2d = {
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      clearRect: () => { drawCalls.clearRect += 1; },
      beginPath: () => {},
      arc: () => { drawCalls.arc += 1; },
      fill: () => {}
    };
    const mockCanvas = {
      width: 300,
      height: 300,
      clientWidth: 300,
      clientHeight: 300,
      getBoundingClientRect: () => ({ width: 320, height: 320 }),
      getContext: (kind) => (kind === '2d' ? mockCtx2d : null)
    };

    const renderer = createKitchenParticleRenderer(mockCanvas, { reducedMotion: true });
    assert.ok(renderer);
    renderer.resize();
    assert.equal(mockCanvas.width, 320);
    renderer.update({ progress: 0.65, burst: 0 });
    renderer.start();
    renderer.stop();
    renderer.destroy();
  });

  await t.test('3. admin.html, admin-vibe.css, and admin.js wire #kbl-webgl-canvas and minimal hairline boot loader cleanly', () => {
    const adminHtml = readProjectFile('admin.html');
    const adminVibeCss = readProjectFile('admin-vibe.css');
    const adminJs = readProjectFile('admin.js');
    const passcodeCss = readProjectFile('passcodeLock.css');

    assert.match(adminHtml, /id="kitchen-boot-loader"[^>]*aria-busy="false"[^>]*style="display:\s*none;"/);
    assert.match(adminHtml, /id="kbl-webgl-canvas"/);
    assert.match(adminHtml, /id="kbl-progressbar"[^>]*role="progressbar"/);
    assert.match(adminHtml, /id="kbl-fill"/);
    assert.match(adminHtml, /id="kbl-percent-num"/);
    assert.match(adminHtml, /id="kbl-status-line"/);
    assert.match(adminHtml, /id="kbl-step-text"/);

    assert.match(adminJs, /createKitchenParticleRenderer/);
    assert.match(adminJs, /function runKitchenBootSequence\(/);
    assert.match(adminJs, /function abortKitchenBootLoader\(/);
    assert.match(adminJs, /verifyingLabel:\s*'Verifying kitchen PIN\.\.\.'/);
    assert.match(adminJs, /onSuccess:\s*\(\)\s*=>\s*\{\s*runKitchenBootSequence\(\);/);
    assert.match(adminJs, /function lockAdminPortal\([^)]*\)\s*\{\s*abortKitchenBootLoader\(\);/);

    assert.match(adminVibeCss, /\.kitchen-boot-loader\s*\{[\s\S]*?background:\s*#000000;/);
    assert.match(adminVibeCss, /\.kbl-webgl-canvas\b/);
    assert.match(adminVibeCss, /\.kbl-hairline-track\b/);
    assert.match(adminVibeCss, /\.kbl-hairline-fill\b/);
    assert.match(adminVibeCss, /\.kbl-pinpoint\b/);
    assert.match(adminVibeCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    assert.match(adminVibeCss, /@media\s+print[\s\S]*#kitchen-boot-loader/);

    assert.match(passcodeCss, /\.ios-passcode-dots\.verifying\s+\.ios-dot/);
    assert.match(passcodeCss, /@keyframes\s+ios-dot-wave/);
  });
});
