import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function readText(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

test('SMM Taj Imperia Play Store Customer TWA & Storefront PWA Configuration', async (t) => {
  const assetlinks = JSON.parse(readText('public/.well-known/assetlinks.json'));
  const manifestJson = JSON.parse(readText('public/manifest.json'));
  const indexHtml = readText('index.html');
  const mainJsx = readText('src/main.jsx');
  const buildGradle = readText('android-customer-twa/app/build.gradle');
  const androidManifest = readText('android-customer-twa/app/src/main/AndroidManifest.xml');
  const stringsXml = readText('android-customer-twa/app/src/main/res/values/strings.xml');
  const colorsXml = readText('android-customer-twa/app/src/main/res/values/colors.xml');
  const launcherJava = readText('android-customer-twa/app/src/main/java/com/foodbliz/smmtaj/SmmTajLauncherActivity.java');
  const workflowYml = readText('.github/workflows/build-customer-twa.yml');

  await t.test('1. Digital Asset Links and Android package identity match com.foodbliz.smmtaj', () => {
    assert.ok(Array.isArray(assetlinks) && assetlinks.length > 0);
    const target = assetlinks[0]?.target;
    assert.equal(target?.namespace, 'android_app');
    assert.equal(target?.package_name, 'com.foodbliz.smmtaj');
    assert.ok(target?.sha256_cert_fingerprints?.length >= 5);
    assert.ok(
      target.sha256_cert_fingerprints.includes('A0:AF:4F:C4:47:6F:FB:25:96:61:AC:42:8B:FF:E4:8C:71:56:51:0A:16:4E:08:7B:66:85:9F:93:BE:BC:27:64'),
      'assetlinks.json must include Play App Signing deployment certificate fingerprint'
    );
    assert.ok(
      target.sha256_cert_fingerprints.includes('6F:B8:5B:CD:B3:3D:7E:D6:DD:89:08:A8:0F:C8:F2:03:AA:D4:F3:0F:7B:D5:AD:FA:EC:7F:19:34:F4:83:72:3B'),
      'assetlinks.json must include Play App Signing hybrid classical certificate fingerprint'
    );
    assert.ok(
      target.sha256_cert_fingerprints.includes('FC:34:0C:9A:67:DE:0C:19:80:B9:74:EF:00:BC:F5:B9:6A:47:B5:AF:0E:89:F0:F5:2E:FE:56:D1:B8:F4:E3:64'),
      'assetlinks.json must include Play App Signing hybrid PQC certificate fingerprint'
    );
    assert.ok(
      target.sha256_cert_fingerprints.includes('4D:A4:8E:A0:71:6D:58:F9:92:DB:1A:67:65:C2:85:73:B4:3C:9D:26:9E:73:C8:3E:4E:19:AE:88:95:B5:7A:3A'),
      'assetlinks.json must include Upload Key certificate fingerprint'
    );

    assert.match(buildGradle, /namespace\s+'com\.foodbliz\.smmtaj'/);
    assert.match(buildGradle, /applicationId\s+"com\.foodbliz\.smmtaj"/);
    assert.match(androidManifest, /android:name="com\.foodbliz\.smmtaj\.SmmTajLauncherActivity"/);
    assert.match(androidManifest, /android:authorities="com\.foodbliz\.smmtaj\.fileprovider"/);
    assert.match(launcherJava, /^package\s+com\.foodbliz\.smmtaj;/m);
  });

  await t.test('2. Play Store SDK targets (compileSdk 36, targetSdk 36, minSdk 24) and TWA deps are set', () => {
    assert.match(buildGradle, /compileSdk\s+36/);
    assert.match(buildGradle, /targetSdk\s+36/);
    assert.match(buildGradle, /minSdk\s+24/);
    assert.match(buildGradle, /com\.google\.androidbrowserhelper:androidbrowserhelper:2\.5\.0/);
    assert.match(buildGradle, /androidx\.browser:browser:1\.8\.0/);
    assert.match(buildGradle, /System\.getenv\("ANDROID_KEYSTORE_PASSWORD"\)/);
    assert.match(buildGradle, /System\.getenv\("ANDROID_KEY_ALIAS"\)/);
    assert.match(buildGradle, /System\.getenv\("ANDROID_KEY_PASSWORD"\)/);
  });

  await t.test('3. Launch URL, deep link autoVerify, splash screen, and Play-safe permissions are configured', () => {
    assert.match(stringsXml, /<string name="app_name">SMM Taj Imperia<\/string>/);
    assert.match(stringsXml, /<string name="launch_url">https:\/\/smmtaj-ramanagara\.foodbliz\.in\/<\/string>/);
    assert.match(stringsXml, /<string name="host_name">smmtaj-ramanagara\.foodbliz\.in<\/string>/);
    assert.match(stringsXml, /https:\/\/smmtaj-ramanagara\.foodbliz\.in/);

    assert.match(androidManifest, /android:autoVerify="true"/);
    assert.match(androidManifest, /android:host="smmtaj-ramanagara\.foodbliz\.in"/);
    assert.match(androidManifest, /android:name="android\.permission\.INTERNET"/);
    assert.match(androidManifest, /android:name="android\.permission\.POST_NOTIFICATIONS"/);
    assert.match(androidManifest, /SPLASH_IMAGE_DRAWABLE_ID/);

    // Ensure no restricted background/alarm/install permissions appear in the storefront TWA
    for (const forbidden of [
      'FOREGROUND_SERVICE',
      'USE_FULL_SCREEN_INTENT',
      'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
      'SCHEDULE_EXACT_ALARM',
      'REQUEST_INSTALL_PACKAGES',
    ]) {
      assert.doesNotMatch(androidManifest, new RegExp(forbidden));
    }

    assert.match(colorsXml, /#341320/i);
    assert.match(colorsXml, /#210A13/i);
  });

  await t.test('4. Storefront index.html, manifest.json, main.jsx, and generated icons are branded for SMM Taj Imperia', () => {
    assert.match(indexHtml, /<link\s+rel="manifest"\s+href="\/manifest\.json"\s*\/?>/i);
    assert.match(indexHtml, /<meta\s+name="theme-color"\s+content="#341320"\s*\/?>/i);
    assert.match(mainJsx, /navigator\.serviceWorker\.register\(\s*['"]\/sw\.js['"]/);

    assert.equal(manifestJson.name, 'SMM Taj Imperia Restaurant');
    assert.equal(manifestJson.short_name, 'SMM Taj Imperia');
    assert.equal(manifestJson.theme_color, '#341320');
    assert.equal(manifestJson.background_color, '#341320');
    assert.doesNotMatch(JSON.stringify(manifestJson), /crispy chicken|Savera/i);

    const requiredAssets = [
      'public/icon-192.png',
      'public/icon-512.png',
      'public/icon-maskable-192.png',
      'public/icon-maskable-512.png',
      'public/icon-192.svg',
      'public/icon-512.svg',
      'public/apple-touch-icon.png',
      'public/favicon.ico',
      'public/favicon-16x16.png',
      'public/favicon-32x32.png',
      'android-customer-twa/app/src/main/res/drawable/portal_logo.png',
      'android-customer-twa/app/src/main/res/drawable/splash.png',
      'android-customer-twa/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png',
      'android-customer-twa/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png',
    ];
    for (const rel of requiredAssets) {
      const stat = fs.statSync(path.join(rootDir, rel));
      assert.ok(stat.size > 100, `${rel} must exist and be non-empty`);
    }
  });

  await t.test('5. GitHub Actions workflow builds AAB and APK using repo secrets', () => {
    assert.match(workflowYml, /ANDROID_KEYSTORE_BASE64/);
    assert.match(workflowYml, /ANDROID_KEYSTORE_PASSWORD/);
    assert.match(workflowYml, /ANDROID_KEY_ALIAS/);
    assert.match(workflowYml, /ANDROID_KEY_PASSWORD/);
    assert.match(workflowYml, /bundleRelease/);
    assert.match(workflowYml, /SMM-Taj-Imperia-Customer\.aab/);
  });
});
