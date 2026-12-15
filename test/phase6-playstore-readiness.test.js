import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const readText = (relPath) => fs.readFileSync(path.join(ROOT, relPath), 'utf8');

test('Phase 6: Android TWA fragment pin, Asset Links, security headers, and account deletion hygiene', async (t) => {
  await t.test('1. build.gradle pins androidx.fragment:fragment:1.8.5 to override transitive 1.0.0', () => {
    const gradle = readText('android-customer-twa/app/build.gradle');
    assert.match(gradle, /implementation\s+['"]com\.google\.android\.play:app-update:2\.1\.0['"]/);
    assert.match(gradle, /implementation\s+['"]androidx\.fragment:fragment:1\.8\.5['"]/);
  });

  await t.test('2. AndroidManifest.xml omits cleartext/restricted permissions and exports only launcher/TWA service', () => {
    const manifest = readText('android-customer-twa/app/src/main/AndroidManifest.xml');
    assert.doesNotMatch(manifest, /android:usesCleartextTraffic\s*=\s*["']true["']/);
    for (const restricted of [
      'CALL_PHONE',
      'ACCESS_BACKGROUND_LOCATION',
      'FOREGROUND_SERVICE_LOCATION',
      'USE_FULL_SCREEN_INTENT',
      'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
      'SCHEDULE_EXACT_ALARM'
    ]) {
      assert.doesNotMatch(manifest, new RegExp(restricted));
    }
    assert.match(manifest, /NotificationPermissionRequestActivity[\s\S]*?android:exported="false"/);
    assert.match(manifest, /androidx\.core\.content\.FileProvider[\s\S]*?android:exported="false"/);
    assert.match(manifest, /android:autoVerify="true"/);
    assert.match(manifest, /android:host="smmtaj-ramanagara\.foodbliz\.in"/);
  });

  await t.test('3. assetlinks.json is valid JSON for com.foodbliz.smmtaj with permanent upload key SHA-256', () => {
    const links = JSON.parse(readText('public/.well-known/assetlinks.json'));
    assert.ok(Array.isArray(links) && links.length >= 1);
    const matching = links.find((entry) => entry?.target?.package_name === 'com.foodbliz.smmtaj');
    assert.ok(matching, 'Expected com.foodbliz.smmtaj assetlinks target');
    assert.ok(
      matching.target.sha256_cert_fingerprints.includes(
        '4D:A4:8E:A0:71:6D:58:F9:92:DB:1A:67:65:C2:85:73:B4:3C:9D:26:9E:73:C8:3E:4E:19:AE:88:95:B5:7A:3A'
      )
    );
  });

  await t.test('4. public/_headers enforces core security headers while permitting Cashfree, Turnstile, and Ola Maps', () => {
    const headers = readText('public/_headers');
    assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
    assert.match(headers, /X-Frame-Options:\s*SAMEORIGIN/);
    assert.match(headers, /Referrer-Policy:\s*strict-origin-when-cross-origin/);
    assert.match(headers, /https:\/\/challenges\.cloudflare\.com/);
    assert.match(headers, /https:\/\/sdk\.cashfree\.com/);
    assert.match(headers, /https:\/\/payments\.cashfree\.com/);
    assert.match(headers, /https:\/\/api\.olamaps\.io/);
  });

  await t.test('5. delete-account.js uses /api/delete-account and safe textContent updates without innerHTML sinks', () => {
    const js = readText('delete-account.js');
    const html = readText('delete-account.html');
    assert.match(js, /fetch\(['"]\/api\/delete-account['"]/);
    assert.doesNotMatch(js, /\.innerHTML\s*=|insertAdjacentHTML|\.outerHTML\s*=/);
    assert.match(html, /support@smmtajimperia\.foodbliz\.in/);
    assert.match(html, /\/privacy\.html/);
  });
});
