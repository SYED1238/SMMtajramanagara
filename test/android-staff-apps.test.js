import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('ANDROID PLAY STORE PIPELINE: SMM Waiter & SMM Kitchen-In (API 36)', () => {
  test('1. .gitignore strictly excludes keystores, keystore.properties, build outputs, and release-builds', () => {
    const gitignore = readText('.gitignore');
    assert.match(gitignore, /^\*\.jks$/m);
    assert.match(gitignore, /^\*\.keystore$/m);
    assert.match(gitignore, /^keystore\.properties$/m);
    assert.match(gitignore, /^android-staff\/\*\*\/build\/$/m);
    assert.match(gitignore, /^android-staff\/release-builds\/$/m);
    assert.match(gitignore, /^android-staff\/keystore\.properties$/m);
  });

  test('2. Gradle config pins API 36, minSdk 24, androidx.fragment >= 1.8.7, and waiter/kitchenIn flavors', () => {
    const gradle = readText('android-staff/app/build.gradle.kts');
    assert.match(gradle, /compileSdk\s*=\s*36/);
    assert.match(gradle, /targetSdk\s*=\s*36/);
    assert.match(gradle, /minSdk\s*=\s*24/);
    assert.match(gradle, /androidx\.fragment:fragment:1\.8\.7/);
    assert.match(gradle, /androidx\.core:core-splashscreen:1\.0\.1/);
    assert.match(gradle, /androidx\.webkit:webkit:/);
    assert.match(gradle, /create\("waiter"\)/);
    assert.match(gradle, /applicationId\s*=\s*"in\.foodbliz\.smm\.waiter"/);
    assert.match(gradle, /resValue\("string",\s*"app_name",\s*"SMM Waiter"\)/);
    assert.match(gradle, /https:\/\/smmtaj-ramanagara\.foodbliz\.in\/waiter/);
    assert.match(gradle, /create\("kitchenIn"\)/);
    assert.match(gradle, /applicationId\s*=\s*"in\.foodbliz\.smm\.kitchen"/);
    assert.match(gradle, /resValue\("string",\s*"app_name",\s*"SMM Kitchen-In"\)/);
    assert.match(gradle, /https:\/\/smmtaj-ramanagara\.foodbliz\.in\/kitchen-in/);
    assert.match(gradle, /buildConfigField\("boolean",\s*"KEEP_SCREEN_ON_ALWAYS",\s*"false"\)/);
    assert.match(gradle, /buildConfigField\("boolean",\s*"KEEP_SCREEN_ON_ALWAYS",\s*"true"\)/);
  });

  test('3. AndroidManifest.xml uses remoteMessaging FGS, predictive back, no orientation lock, and strips restricted permissions', () => {
    const manifest = readText('android-staff/app/src/main/AndroidManifest.xml');
    assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS/);
    assert.match(manifest, /android\.permission\.FOREGROUND_SERVICE/);
    assert.match(manifest, /android\.permission\.FOREGROUND_SERVICE_REMOTE_MESSAGING/);
    assert.match(manifest, /android:foregroundServiceType="remoteMessaging"/);
    assert.match(manifest, /android:enableOnBackInvokedCallback="true"/);

    for (const stripped of [
      'USE_FULL_SCREEN_INTENT',
      'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
      'SCHEDULE_EXACT_ALARM',
      'USE_EXACT_ALARM'
    ]) {
      assert.match(manifest, new RegExp(`${stripped}"\\s+tools:node="remove"`));
    }

    assert.doesNotMatch(manifest, /android:screenOrientation/);
    assert.doesNotMatch(manifest, /android:usesCleartextTraffic="true"/);
  });

  test('4. Native Kotlin layer implements edge-to-edge, OnBackPressedDispatcher, 3 channels, WAV alarms, Stop Alarm receiver, 5m reminders, and SMMNative bridge', () => {
    const mainActivity = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/MainActivity.kt');
    const notifHelper = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/NotificationHelper.kt');
    const audioMgr = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/AlarmAudioManager.kt');
    const receiver = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/AlarmActionReceiver.kt');
    const service = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/OrderMonitorService.kt');
    const bridge = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/WebAppInterface.kt');

    assert.match(mainActivity, /enableEdgeToEdge\s*\(/);
    assert.match(mainActivity, /WindowInsetsCompat\.Type\.systemBars\(\)\s+or\s+WindowInsetsCompat\.Type\.ime\(\)/);
    assert.match(mainActivity, /onBackPressedDispatcher\.addCallback/);
    assert.doesNotMatch(mainActivity, /override\s+fun\s+onBackPressed\s*\(/);
    assert.match(mainActivity, /addJavascriptInterface\s*\(\s*WebAppInterface\(this\)\s*,\s*"SMMNative"\s*\)/);
    assert.match(mainActivity, /registerDefaultNetworkCallback/);
    assert.match(mainActivity, /No Internet — Switch to Wi-Fi or Mobile Hotspot/);

    assert.match(notifHelper, /"smm_urgent_alarms"/);
    assert.match(notifHelper, /"smm_reminders"/);
    assert.match(notifHelper, /"smm_live_status"/);
    assert.match(notifHelper, /Stop Alarm/);
    assert.match(notifHelper, /Open Kitchen/);
    assert.match(notifHelper, /Open Table/);

    assert.match(audioMgr, /R\.raw\.alarm_ticket/);
    assert.match(audioMgr, /R\.raw\.alarm_cancel/);
    assert.match(audioMgr, /R\.raw\.alarm_ready/);
    assert.ok(fs.existsSync(path.join(ROOT, 'android-staff/app/src/main/res/raw/alarm_ticket.wav')));
    assert.ok(fs.existsSync(path.join(ROOT, 'android-staff/app/src/main/res/raw/alarm_cancel.wav')));
    assert.ok(fs.existsSync(path.join(ROOT, 'android-staff/app/src/main/res/raw/alarm_ready.wav')));

    assert.match(receiver, /AlarmAudioManager\.stopAlarm/);
    assert.match(receiver, /StaffMonitorState\.silenceRinging/);
    assert.match(receiver, /MainActivity\.notifyWebViewAlarmStopped/);

    assert.match(service, /ServiceInfo\.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING/);
    assert.match(service, /setInexactRepeating/);
    assert.doesNotMatch(service, /setExact/);
    assert.match(service, /REMINDER_INTERVAL_MS\s*=\s*5\s*\*\s*60\s*\*\s*1000L/);
    assert.match(service, /if\s*\(!StaffMonitorState\.isAppInForeground/);

    for (const fnName of [
      'triggerAlarm',
      'acknowledgeAlert',
      'stopAlarm',
      'updateOngoingStatus',
      'setShiftState',
      'requestNotificationPermission',
      'isNotificationPermissionGranted',
      'vibrate'
    ]) {
      assert.match(bridge, new RegExp(`@JavascriptInterface[\\s\\S]*?fun\\s+${fnName}\\s*\\(`));
    }
  });

  test('5. Web nativeBridge.ts & React portal hooks remain safe, additive, and zero-polling', () => {
    const bridgeTs = readText('src/lib/nativeBridge.ts');
    const waiterJsx = readText('src/waiter/WaiterApp.jsx');
    const kitchenJsx = readText('src/kitchenIn/KitchenInApp.jsx');

    assert.match(bridgeTs, /window\.SMMNative/);
    assert.match(waiterJsx, /triggerNativeAlarm/);
    assert.match(waiterJsx, /acknowledgeNativeAlert/);
    assert.match(waiterJsx, /setNativeShiftState/);
    assert.doesNotMatch(waiterJsx, /\bsetInterval\s*\(/);

    assert.match(kitchenJsx, /triggerNativeAlarm/);
    assert.match(kitchenJsx, /acknowledgeNativeAlert/);
    assert.match(kitchenJsx, /updateNativeOngoingStatus/);
    assert.match(kitchenJsx, /setNativeShiftState/);
    assert.doesNotMatch(kitchenJsx, /\bsetInterval\s*\(/);
  });

  test('6. package.json scripts, assetlinks.json, and Play Store release docs are complete', () => {
    const pkg = JSON.parse(readText('package.json'));
    for (const scriptName of [
      'android:aab:waiter',
      'android:aab:kitchen-in',
      'android:aab:all',
      'android:apk:waiter',
      'android:apk:kitchen-in'
    ]) {
      assert.ok(pkg.scripts?.[scriptName], `Expected script ${scriptName}`);
    }

    const links = JSON.parse(readText('public/.well-known/assetlinks.json'));
    assert.equal(links[0]?.target?.package_name, 'com.foodbliz.smmtaj');
    assert.ok(links.some(e => e?.target?.package_name === 'in.foodbliz.smm.waiter'));
    assert.ok(links.some(e => e?.target?.package_name === 'in.foodbliz.smm.kitchen'));

    const guide = readText('docs/PLAY_STORE_WAITER_KITCHEN.md');
    assert.match(guide, /remoteMessaging/);
    assert.match(guide, /in\.foodbliz\.smm\.waiter/);
    assert.match(guide, /in\.foodbliz\.smm\.kitchen/);
  });

  test('7. Audit Security & Lifecycle Hardening: trusted HTTPS caller, SSRF-safe baseUrl, scheme allowlist & Stop-Alarm resume guard', () => {
    const mainActivity = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/MainActivity.kt');
    const bridge = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/WebAppInterface.kt');
    const state = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/StaffMonitorState.kt');
    const service = readText('android-staff/app/src/main/java/in/foodbliz/smm/staff/OrderMonitorService.kt');
    const waiterJsx = readText('src/waiter/WaiterApp.jsx');

    // Trusted origin check requires HTTPS (or BuildConfig.DEBUG localhost) & rejects empty origin
    assert.match(mainActivity, /fun isTrustedPortalUrl/);
    assert.match(mainActivity, /fun sanitizeTrustedBaseUrl/);
    assert.match(bridge, /MainActivity\.isTrustedPortalUrl\(activity\.getCurrentPortalUrl\(\)\)/);
    assert.match(bridge, /MainActivity\.sanitizeTrustedBaseUrl\(baseUrl\)/);
    assert.match(service, /if \(!MainActivity\.isTrustedPortalUrl\(baseUrl\)\) return/);

    // shouldOverrideUrlLoading blocks arbitrary schemes instead of opening ACTION_VIEW fallback
    assert.match(mainActivity, /scheme == "https" && \(host == "wa\.me" \|\| host == "api\.whatsapp\.com"\)/);
    assert.match(mainActivity, /\/\/ Block file:\/\/, intent:\/\/, content:\/\/, javascript:, or untrusted origins[\s\S]*?return true/);

    // Dismissed (silenced) alarms do not restart ringing on open, while pending 5m reminders persist until acknowledgeAlert
    assert.match(state, /private const val KEY_SILENCED_IDS = "silenced_alert_ids"/);
    assert.match(state, /fun silenceRinging\(context: Context, specificAlertId: String = ""\)/);
    assert.match(state, /fun isSilenced\(context: Context, alertId: String\)/);
    assert.match(bridge, /StaffMonitorState\.isSilenced\(appCtx, cleanId\)/);
    assert.match(service, /StaffMonitorState\.isSilenced\(this, alertId\)/);
    assert.match(waiterJsx, /subscribeNativeAlarmStopped/);
  });
});
