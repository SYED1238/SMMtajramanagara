package `in`.foodbliz.smm.staff

import android.webkit.JavascriptInterface

/**
 * Clean `@JavascriptInterface` bridge exposed to `/waiter` and `/kitchen-in` as `window.SMMNative`.
 * All mutating methods verify the WebView is currently on a trusted HTTPS SMM / FoodBliz origin.
 */
class WebAppInterface(private val activity: MainActivity) {

    private fun isTrustedCaller(): Boolean {
        return MainActivity.isTrustedPortalUrl(activity.getCurrentPortalUrl())
    }

    @JavascriptInterface
    fun triggerAlarm(alertId: String?, title: String?, body: String?, type: String?, loopSound: Boolean) {
        if (!isTrustedCaller()) return
        val appCtx = activity.applicationContext
        val cleanId = alertId.orEmpty().trim().ifEmpty { "smm-${System.currentTimeMillis()}" }
        val cleanTitle = title.orEmpty().trim().ifEmpty { appCtx.getString(R.string.app_name) }
        val cleanBody = body.orEmpty().trim()
        val cleanType = type.orEmpty().trim().ifEmpty { "new_ticket" }

        if (StaffMonitorState.isAcknowledged(appCtx, cleanId) || StaffMonitorState.isSilenced(appCtx, cleanId)) {
            return
        }

        StaffMonitorState.registerActiveAlert(appCtx, cleanId, cleanTitle, cleanBody, cleanType)
        NotificationHelper.showUrgentAlert(appCtx, cleanId, cleanTitle, cleanBody, cleanType)
        AlarmAudioManager.startAlarm(appCtx, cleanType, loopSound)
    }

    @JavascriptInterface
    fun acknowledgeAlert(alertId: String?) {
        if (!isTrustedCaller()) return
        val appCtx = activity.applicationContext
        val cleanId = alertId.orEmpty().trim()
        if (cleanId.isNotEmpty()) {
            StaffMonitorState.acknowledgeAlert(appCtx, cleanId)
            NotificationHelper.cancelAlertNotifications(appCtx, cleanId)
        }
        if (!StaffMonitorState.hasActiveRinging()) {
            AlarmAudioManager.stopAlarm(appCtx)
        }
    }

    @JavascriptInterface
    fun stopAlarm() {
        if (!isTrustedCaller()) return
        val appCtx = activity.applicationContext
        AlarmAudioManager.stopAlarm(appCtx)
        val silenced = StaffMonitorState.silenceRinging(appCtx)
        for (id in silenced) {
            NotificationHelper.cancelUrgentNotification(appCtx, id)
        }
    }

    @JavascriptInterface
    fun updateOngoingStatus(activeCount: Int, statusText: String?) {
        if (!isTrustedCaller()) return
        val appCtx = activity.applicationContext
        val safeCount = activeCount.coerceAtLeast(0)
        val safeText = statusText.orEmpty().trim()
        StaffMonitorState.saveOngoingStatus(appCtx, safeCount, safeText)
        if (StaffMonitorState.isShiftActive(appCtx)) {
            NotificationHelper.updateOngoingStatus(appCtx, safeCount, safeText)
        }
    }

    @JavascriptInterface
    fun setShiftState(active: Boolean, role: String?, baseUrl: String?) {
        if (!isTrustedCaller()) return
        val appCtx = activity.applicationContext
        val cleanRole = role.orEmpty().trim().lowercase()
        val resolvedRole = if (cleanRole == "waiter" || cleanRole == "kitchen-in") cleanRole else BuildConfig.APP_ROLE
        val resolvedBase = MainActivity.sanitizeTrustedBaseUrl(baseUrl)

        StaffMonitorState.setShiftState(appCtx, active, resolvedRole, resolvedBase)
        if (active) {
            OrderMonitorService.resetAuthRejection()
            OrderMonitorService.startForShift(appCtx)
        } else {
            OrderMonitorService.stopForShift(appCtx)
        }
    }

    @JavascriptInterface
    fun setAuthContext(token: String?, userId: String?) {
        if (!isTrustedCaller()) return
        val appCtx = activity.applicationContext
        StaffMonitorState.setAuthContext(appCtx, token.orEmpty(), userId.orEmpty())
        if (!token.isNullOrBlank()) {
            OrderMonitorService.resetAuthRejection()
        }
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
        if (!isTrustedCaller()) return
        activity.requestNotificationPermissionFromBridge()
    }

    @JavascriptInterface
    fun isNotificationPermissionGranted(): Boolean {
        return NotificationHelper.canPostNotifications(activity.applicationContext)
    }

    @JavascriptInterface
    fun openNotificationSettings() {
        if (!isTrustedCaller()) return
        activity.openAppNotificationSettings()
    }

    @JavascriptInterface
    fun vibrate(patternType: String?) {
        if (!isTrustedCaller()) return
        AlarmAudioManager.vibrate(activity.applicationContext, patternType.orEmpty())
    }

    @JavascriptInterface
    fun isNativeApp(): Boolean = true
}
