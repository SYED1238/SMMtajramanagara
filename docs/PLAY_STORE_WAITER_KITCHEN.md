# Google Play Store Release Guide — SMM Waiter & SMM Kitchen-In

This guide covers building, signing, verifying, and submitting **SMM Waiter** (`in.foodbliz.smm.waiter`) and **SMM Kitchen-In** (`in.foodbliz.smm.kitchen`) from the `android-staff/` Gradle project.

---

## 1. Generate & Back Up Upload Keystores (One-Time Setup)

Run the keystore generator from the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/android-generate-keystores.ps1
```

This creates two gitignored upload keystores under `android-staff/keystores/` and writes `android-staff/keystore.properties`:
- `android-staff/keystores/smm-waiter-upload.jks` (`in.foodbliz.smm.waiter`)
- `android-staff/keystores/smm-kitchen-in-upload.jks` (`in.foodbliz.smm.kitchen`)

> **CRITICAL:** Never commit `*.jks`, `*.keystore`, or `keystore.properties` to Git. Immediately back up `android-staff/keystores/` and `android-staff/keystore.properties` to an encrypted password manager / offline drive. Losing an upload keystore requires a Play Console Upload Key Reset request.

---

## 2. Build Signed Release `.aab` Bundles & Test `.apk` Files

From the repository root:

```powershell
# Build both Play Store App Bundles (.aab)
npm run android:aab:all

# Or build individually:
npm run android:aab:waiter
npm run android:aab:kitchen-in

# Build signed release APKs for instant USB / adb device testing:
npm run android:apk:waiter
npm run android:apk:kitchen-in
```

Outputs are written to `android-staff/release-builds/`:
- `android-staff/release-builds/smm-waiter-v<version>.aab`
- `android-staff/release-builds/smm-kitchen-in-v<version>.aab`
- `android-staff/release-builds/smm-waiter-v<version>.apk`
- `android-staff/release-builds/smm-kitchen-in-v<version>.apk`

To install APKs directly on a connected Waiter phone or Kitchen tablet:

```powershell
adb install -r android-staff/release-builds/smm-waiter-v1.0.0.apk
adb install -r android-staff/release-builds/smm-kitchen-in-v1.0.0.apk
```

---

## 3. Google Play Console Compliance Settings (API 36 / Android 16)

Both apps target **Android 16 (API 36)** with `minSdk 24`, pure Kotlin (16 KB page-size clean), `enableEdgeToEdge()`, `OnBackPressedDispatcher` predictive back, no orientation restrictions, and zero restricted permissions (`USE_FULL_SCREEN_INTENT`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, and `SCHEDULE_EXACT_ALARM` are explicitly stripped).

### Play Console → App Content → Foreground Service Declaration (`remoteMessaging`)

When submitting either app in Google Play Console, declare the `remoteMessaging` foreground service type using the exact rationale below:

> **Foreground Service Type:** `remoteMessaging` (`FOREGROUND_SERVICE_REMOTE_MESSAGING`)
>
> **User-Facing Purpose & Explanation:**
> "SMM Waiter / SMM Kitchen-In is a dedicated restaurant staff operations app used during active dining shifts. When a staff member signs in with their floor/kitchen PIN, the app starts a user-visible persistent foreground service notification (`SMM Kitchen Live` / `SMM Waiter Active`) to keep real-time order messaging, incoming Kitchen Order Ticket (KOT) alerts, dish-ready alerts, and 5-minute unacknowledged ticket reminders reliable while the screen dims or the device is in a waiter's pocket. Staff can immediately silence alerts with the notification's `Stop Alarm` action, and the foreground service stops automatically as soon as the staff member logs out or ends their shift."

### Other Play Console Declarations Checklist
- **Data Safety:** Staff apps do not collect consumer advertising IDs or background location. Only PIN-authenticated shift session state and operational order IDs are processed over HTTPS (`https://smmtaj-ramanagara.foodbliz.in`).
- **App Access (Review Instructions):** Provide a temporary test Waiter PIN (for `SMM Waiter`) and test Kitchen PIN (for `SMM Kitchen-In`) in Play Console → *App Content → App Access* so Google Play reviewers can sign in past the PIN screen.
- **Notifications Permission:** `POST_NOTIFICATIONS` is requested cleanly at runtime on Android 13+, with an in-app `Enable Alerts` banner fallback if denied.

---

## 4. Internal Testing vs. Production Track Rollout

1. Upload the `.aab` first to **Internal Testing** in Play Console (installable within minutes on staff test devices).
2. Verify on a physical Android 13–16 phone/tablet:
   - First-launch `POST_NOTIFICATIONS` prompt & notification channels (`smm_urgent_alarms`, `smm_reminders`, `smm_live_status`).
   - 1-tap `Stop Alarm` action in the notification shade silences looping sound + vibration without unlocking/navigating.
   - 5-minute reminder fires on `smm_reminders` if a new ticket (`SMM Kitchen-In`) or ready dish (`SMM Waiter`) stays unacknowledged.
   - Airplane mode / Wi-Fi drop shows the warm-cream offline overlay and auto-recovers when hotspot/Wi-Fi returns.
3. For personal developer accounts requiring closed testing before Production, promote through **Closed Testing (12+ testers for 14 days)**; for organization accounts, promote straight from **Internal Testing → Production**.

---

## 5. Update `public/.well-known/assetlinks.json` with Play App Signing SHA-256

After uploading the first `.aab` for each app to Play Console:
1. Open Play Console → **Test and release → Setup → App integrity → Play App Signing**.
2. Copy the **App signing key certificate SHA-256 fingerprint** (and any hybrid key fingerprints if shown) for both `in.foodbliz.smm.waiter` and `in.foodbliz.smm.kitchen`.
3. Add those SHA-256 fingerprints alongside the upload key SHA-256 in `public/.well-known/assetlinks.json` and deploy the site (`npm run deploy`) so `https://smmtaj-ramanagara.foodbliz.in/.well-known/assetlinks.json` verifies App Links for both Play-signed apps.
