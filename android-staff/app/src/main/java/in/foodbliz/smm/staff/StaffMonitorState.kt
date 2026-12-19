package `in`.foodbliz.smm.staff

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone
import java.util.concurrent.ConcurrentHashMap

data class PendingAlert(
    val alertId: String,
    val title: String,
    val body: String,
    val type: String,
    val createdAtMs: Long,
    var reminderWavesSent: Int = 0
)

/**
 * Thread-safe persistent state store for active shift status, unacknowledged alerts (5-min reminders),
 * acknowledged alarm IDs, and background-sync deduplication.
 */
object StaffMonitorState {
    private const val PREFS_NAME = "smm_staff_monitor_prefs"
    private const val KEY_SHIFT_ACTIVE = "shift_active"
    private const val KEY_SHIFT_ROLE = "shift_role"
    private const val KEY_BASE_URL = "base_url"
    private const val KEY_STAFF_TOKEN = "staff_token"
    private const val KEY_WAITER_ID = "waiter_id"
    private const val KEY_STATUS_COUNT = "status_count"
    private const val KEY_STATUS_TEXT = "status_text"
    private const val KEY_PENDING_ALERTS = "pending_alerts_json"
    private const val KEY_SILENCED_IDS = "silenced_alert_ids"
    private const val KEY_ACK_IDS = "acknowledged_ids"
    private const val KEY_KNOWN_BG_IDS = "known_bg_ids"
    private const val MAX_STORED_IDS = 250

    @Volatile
    var isAppInForeground: Boolean = false

    @Volatile
    var isBackgroundSeeded: Boolean = false

    private val pendingAlerts = ConcurrentHashMap<String, PendingAlert>()
    private val activeRingingIds = java.util.Collections.synchronizedSet(LinkedHashSet<String>())
    private val silencedIds = java.util.Collections.synchronizedSet(LinkedHashSet<String>())
    private val acknowledgedIds = java.util.Collections.synchronizedSet(LinkedHashSet<String>())
    private val knownBackgroundIds = java.util.Collections.synchronizedSet(LinkedHashSet<String>())

    @Volatile
    private var loadedFromPrefs = false

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    fun ensureLoaded(context: Context) {
        if (loadedFromPrefs) return
        val p = prefs(context)
        p.getStringSet(KEY_ACK_IDS, null)?.let { acknowledgedIds.addAll(it) }
        p.getStringSet(KEY_SILENCED_IDS, null)?.let { silencedIds.addAll(it) }
        p.getStringSet(KEY_KNOWN_BG_IDS, null)?.let { knownBackgroundIds.addAll(it) }
        val rawPending = p.getString(KEY_PENDING_ALERTS, null)
        if (!rawPending.isNullOrBlank()) {
            try {
                val arr = JSONArray(rawPending)
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val id = obj.optString("alertId", "").trim()
                    if (id.isEmpty()) continue
                    pendingAlerts[id] = PendingAlert(
                        alertId = id,
                        title = obj.optString("title", ""),
                        body = obj.optString("body", ""),
                        type = obj.optString("type", ""),
                        createdAtMs = obj.optLong("createdAtMs", System.currentTimeMillis()),
                        reminderWavesSent = obj.optInt("reminderWavesSent", 0)
                    )
                }
            } catch (_: Exception) {
            }
        }
        loadedFromPrefs = true
    }

    fun setShiftState(context: Context, active: Boolean, role: String, baseUrl: String) {
        ensureLoaded(context)
        val cleanRole = role.trim().lowercase().let { if (it == "waiter" || it == "kitchen-in") it else BuildConfig.APP_ROLE }
        val cleanBase = MainActivity.sanitizeTrustedBaseUrl(baseUrl)
        val editor = prefs(context).edit()
            .putBoolean(KEY_SHIFT_ACTIVE, active)
            .putString(KEY_SHIFT_ROLE, cleanRole)
            .putString(KEY_BASE_URL, cleanBase)

        if (!active) {
            isBackgroundSeeded = false
            pendingAlerts.clear()
            activeRingingIds.clear()
            silencedIds.clear()
            knownBackgroundIds.clear()
            editor.remove(KEY_STAFF_TOKEN)
                .remove(KEY_WAITER_ID)
                .remove(KEY_PENDING_ALERTS)
                .remove(KEY_SILENCED_IDS)
                .remove(KEY_KNOWN_BG_IDS)
                .putInt(KEY_STATUS_COUNT, 0)
                .remove(KEY_STATUS_TEXT)
        }
        editor.apply()
    }

    fun isShiftActive(context: Context): Boolean =
        prefs(context).getBoolean(KEY_SHIFT_ACTIVE, false)

    fun getShiftRole(context: Context): String =
        prefs(context).getString(KEY_SHIFT_ROLE, BuildConfig.APP_ROLE) ?: BuildConfig.APP_ROLE

    fun getBaseUrl(context: Context): String =
        MainActivity.sanitizeTrustedBaseUrl(prefs(context).getString(KEY_BASE_URL, BuildConfig.DEFAULT_BASE_URL))

    fun setAuthContext(context: Context, token: String, userId: String) {
        val cleanToken = token.trim()
        val cleanUser = userId.trim()
        val editor = prefs(context).edit()
        if (cleanToken.isEmpty()) {
            editor.remove(KEY_STAFF_TOKEN)
        } else {
            editor.putString(KEY_STAFF_TOKEN, cleanToken)
        }
        if (cleanUser.isEmpty()) {
            editor.remove(KEY_WAITER_ID)
        } else {
            editor.putString(KEY_WAITER_ID, cleanUser)
        }
        editor.apply()
    }

    fun getStaffToken(context: Context): String =
        prefs(context).getString(KEY_STAFF_TOKEN, "") ?: ""

    fun getWaiterId(context: Context): String =
        prefs(context).getString(KEY_WAITER_ID, "") ?: ""

    fun saveOngoingStatus(context: Context, activeCount: Int, statusText: String) {
        prefs(context).edit()
            .putInt(KEY_STATUS_COUNT, activeCount.coerceAtLeast(0))
            .putString(KEY_STATUS_TEXT, statusText)
            .apply()
    }

    fun getSavedStatusCount(context: Context): Int =
        prefs(context).getInt(KEY_STATUS_COUNT, 0).coerceAtLeast(0)

    fun getSavedStatusText(context: Context): String =
        prefs(context).getString(KEY_STATUS_TEXT, "") ?: ""

    fun isWithinOperatingHoursIst(): Boolean {
        return try {
            val cal = Calendar.getInstance(TimeZone.getTimeZone("Asia/Kolkata"))
            val hour = cal.get(Calendar.HOUR_OF_DAY)
            // Quiet maintenance window: 03:00 AM to 08:59 AM IST
            !(hour in 3..8)
        } catch (_: Exception) {
            true
        }
    }

    fun registerActiveAlert(context: Context, alertId: String, title: String, body: String, type: String) {
        ensureLoaded(context)
        val cleanId = alertId.trim()
        if (cleanId.isEmpty()) return
        activeRingingIds.add(cleanId)
        synchronized(acknowledgedIds) {
            acknowledgedIds.remove(cleanId)
        }
        synchronized(knownBackgroundIds) {
            knownBackgroundIds.add(cleanId)
            trimSet(knownBackgroundIds)
        }
        if (shouldTrackReminder(type)) {
            pendingAlerts.putIfAbsent(
                cleanId,
                PendingAlert(
                    alertId = cleanId,
                    title = title,
                    body = body,
                    type = type,
                    createdAtMs = System.currentTimeMillis(),
                    reminderWavesSent = 0
                )
            )
        }
        persistAlertState(context)
    }

    fun acknowledgeAlert(context: Context, alertId: String) {
        ensureLoaded(context)
        val cleanId = alertId.trim()
        if (cleanId.isEmpty()) return
        pendingAlerts.remove(cleanId)
        activeRingingIds.remove(cleanId)
        synchronized(silencedIds) {
            silencedIds.remove(cleanId)
        }
        synchronized(acknowledgedIds) {
            acknowledgedIds.add(cleanId)
            trimSet(acknowledgedIds)
        }
        persistAlertState(context)
    }

    /**
     * Silences active ringing state and remembers silenced IDs across resume/relaunch so dismissed
     * alarms do NOT restart ringing, without marking pending 5-minute unclaimed reminders as
     * acknowledged (until staff explicitly claims/serves the ticket or item).
     */
    fun silenceRinging(context: Context, specificAlertId: String = ""): List<String> {
        ensureLoaded(context)
        val silenced = ArrayList<String>()
        val cleanSpecific = specificAlertId.trim()
        synchronized(activeRingingIds) {
            silenced.addAll(activeRingingIds)
            activeRingingIds.clear()
        }
        synchronized(silencedIds) {
            silencedIds.addAll(silenced)
            if (cleanSpecific.isNotEmpty()) {
                silencedIds.add(cleanSpecific)
                if (!silenced.contains(cleanSpecific)) silenced.add(cleanSpecific)
            }
            trimSet(silencedIds)
        }
        persistAlertState(context)
        return silenced
    }

    fun hasActiveRinging(): Boolean = activeRingingIds.isNotEmpty()

    fun isSilenced(context: Context, alertId: String): Boolean {
        ensureLoaded(context)
        return silencedIds.contains(alertId.trim())
    }

    fun isAcknowledged(context: Context, alertId: String): Boolean {
        ensureLoaded(context)
        return acknowledgedIds.contains(alertId.trim())
    }

    fun isKnownBackgroundId(context: Context, alertId: String): Boolean {
        ensureLoaded(context)
        return knownBackgroundIds.contains(alertId.trim())
    }

    fun markKnownBackgroundId(context: Context, alertId: String) {
        ensureLoaded(context)
        val clean = alertId.trim()
        if (clean.isEmpty()) return
        synchronized(knownBackgroundIds) {
            knownBackgroundIds.add(clean)
            trimSet(knownBackgroundIds)
        }
        persistAlertState(context)
    }

    fun getPendingAlertsSnapshot(context: Context): List<PendingAlert> {
        ensureLoaded(context)
        return pendingAlerts.values.toList()
    }

    fun updatePendingAlertWave(context: Context, alertId: String, wave: Int) {
        ensureLoaded(context)
        pendingAlerts[alertId]?.reminderWavesSent = wave
        persistAlertState(context)
    }

    fun removePendingAlert(context: Context, alertId: String) {
        ensureLoaded(context)
        pendingAlerts.remove(alertId)
        persistAlertState(context)
    }

    private fun shouldTrackReminder(type: String): Boolean {
        val norm = type.trim().lowercase()
        return norm == "new_ticket" || norm == "food_ready" || norm == "cancel"
    }

    private fun trimSet(set: MutableSet<String>) {
        val it = set.iterator()
        while (set.size > MAX_STORED_IDS && it.hasNext()) {
            it.next()
            it.remove()
        }
    }

    @Synchronized
    private fun persistAlertState(context: Context) {
        try {
            val arr = JSONArray()
            for (item in pendingAlerts.values) {
                arr.put(
                    JSONObject().apply {
                        put("alertId", item.alertId)
                        put("title", item.title)
                        put("body", item.body)
                        put("type", item.type)
                        put("createdAtMs", item.createdAtMs)
                        put("reminderWavesSent", item.reminderWavesSent)
                    }
                )
            }
            val ackCopy = synchronized(acknowledgedIds) { LinkedHashSet(acknowledgedIds) }
            val silencedCopy = synchronized(silencedIds) { LinkedHashSet(silencedIds) }
            val knownCopy = synchronized(knownBackgroundIds) { LinkedHashSet(knownBackgroundIds) }
            prefs(context).edit()
                .putString(KEY_PENDING_ALERTS, arr.toString())
                .putStringSet(KEY_ACK_IDS, ackCopy)
                .putStringSet(KEY_SILENCED_IDS, silencedCopy)
                .putStringSet(KEY_KNOWN_BG_IDS, knownCopy)
                .apply()
        } catch (_: Exception) {
        }
    }
}
