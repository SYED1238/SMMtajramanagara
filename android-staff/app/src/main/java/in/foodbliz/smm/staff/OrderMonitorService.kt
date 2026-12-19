package `in`.foodbliz.smm.staff

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.OffsetDateTime

/**
 * Long-lived Foreground Service (`foregroundServiceType="remoteMessaging"`) for SMM Waiter & Kitchen-In.
 *
 * Zero-polling invariant:
 * - While the app is in the foreground, 100% of alarms & notifications arrive directly from Supabase Realtime
 *   via `window.SMMNative` with ZERO extra HTTP polling.
 * - Background monitoring engages ONLY while the app is backgrounded/screen-off during an active logged-in
 *   staff shift and operating hours, using short-scoped PARTIAL_WAKE_LOCK bursts and an inexact watchdog.
 * - Continuously tracks unacknowledged NEW kitchen tickets and READY waiter dishes for 5-minute reminders.
 */
class OrderMonitorService : Service() {

    companion object {
        private const val TAG = "OrderMonitorService"
        private const val HEARTBEAT_INTERVAL_MS = 30_000L
        private const val REMINDER_INTERVAL_MS = 5 * 60 * 1000L
        private const val MAX_REMINDER_WAVES = 5
        private const val WATCHDOG_INTERVAL_MS = 15 * 60 * 1000L
        private const val ACTION_START_SHIFT = "in.foodbliz.smm.staff.ACTION_START_SHIFT"
        private const val ACTION_STOP_SHIFT = "in.foodbliz.smm.staff.ACTION_STOP_SHIFT"

        @Volatile
        private var instance: OrderMonitorService? = null

        @Volatile
        private var authRejected: Boolean = false

        fun isRunning(): Boolean = instance?.isServiceRunning == true

        fun resetAuthRejection() {
            authRejected = false
        }

        fun startForShift(context: Context) {
            val appCtx = context.applicationContext
            if (!StaffMonitorState.isShiftActive(appCtx)) return
            val intent = Intent(appCtx, OrderMonitorService::class.java).apply {
                action = ACTION_START_SHIFT
            }
            try {
                ContextCompat.startForegroundService(appCtx, intent)
            } catch (e: Exception) {
                Log.w(TAG, "Failed to start foreground service: ${e.message}")
            }
        }

        fun stopForShift(context: Context) {
            val appCtx = context.applicationContext
            cancelInexactWatchdogs(appCtx)
            AlarmAudioManager.stopAlarm(appCtx)
            instance?.stopCleanly()
            try {
                appCtx.stopService(Intent(appCtx, OrderMonitorService::class.java))
            } catch (_: Exception) {
            }
            try {
                val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.cancel(NotificationHelper.SERVICE_NOTIFICATION_ID)
            } catch (_: Exception) {
            }
        }

        fun cancelInexactWatchdogs(context: Context) {
            val appCtx = context.applicationContext
            val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            for (reqCode in intArrayOf(2001, 2002)) {
                val intent = Intent(appCtx, MonitorBootReceiver::class.java).apply {
                    action = MonitorBootReceiver.ACTION_RESTART_MONITOR
                }
                val pi = PendingIntent.getBroadcast(appCtx, reqCode, intent, flags)
                if (pi != null) {
                    am.cancel(pi)
                    pi.cancel()
                }
            }
        }
    }

    @Volatile
    private var isServiceRunning = false

    private var workerThread: HandlerThread? = null
    private var workerHandler: Handler? = null
    private var knownMenuVersion: String = ""

    private val heartbeatRunnable = object : Runnable {
        override fun run() {
            if (!isServiceRunning) return
            try {
                if (!StaffMonitorState.isShiftActive(this@OrderMonitorService)) {
                    stopCleanly()
                    return
                }
                checkUnclaimedReminders()
                if (!StaffMonitorState.isAppInForeground &&
                    StaffMonitorState.isWithinOperatingHoursIst() &&
                    !authRejected &&
                    StaffMonitorState.getStaffToken(this@OrderMonitorService).isNotBlank()
                ) {
                    performLightweightBackgroundCheck()
                }
            } catch (e: Exception) {
                Log.w(TAG, "Heartbeat tick error: ${e.message}")
            } finally {
                if (isServiceRunning) {
                    workerHandler?.postDelayed(this, HEARTBEAT_INTERVAL_MS)
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        StaffMonitorState.ensureLoaded(this)
        NotificationHelper.ensureChannels(this)

        startForegroundCompat()

        if (!StaffMonitorState.isShiftActive(this)) {
            stopCleanly()
            return
        }

        val thread = HandlerThread("SMMStaffMonitorWorker").apply { start() }
        workerThread = thread
        workerHandler = Handler(thread.looper)
        isServiceRunning = true

        scheduleInexactWatchdog()
        workerHandler?.postDelayed(heartbeatRunnable, HEARTBEAT_INTERVAL_MS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_SHIFT || !StaffMonitorState.isShiftActive(this)) {
            stopCleanly()
            return START_NOT_STICKY
        }

        startForegroundCompat()
        if (!isServiceRunning && workerHandler != null) {
            isServiceRunning = true
            workerHandler?.removeCallbacks(heartbeatRunnable)
            workerHandler?.postDelayed(heartbeatRunnable, HEARTBEAT_INTERVAL_MS)
        }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (StaffMonitorState.isShiftActive(this) && StaffMonitorState.getStaffToken(this).isNotBlank()) {
            try {
                val restartIntent = Intent(applicationContext, MonitorBootReceiver::class.java).apply {
                    action = MonitorBootReceiver.ACTION_RESTART_MONITOR
                }
                val pi = PendingIntent.getBroadcast(
                    applicationContext,
                    2002,
                    restartIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                val am = applicationContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                am?.setAndAllowWhileIdle(
                    AlarmManager.ELAPSED_REALTIME_WAKEUP,
                    SystemClock.elapsedRealtime() + 2_500L,
                    pi
                )
            } catch (e: Exception) {
                Log.w(TAG, "Task-removed restart scheduling skipped: ${e.message}")
            }
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isServiceRunning = false
        workerHandler?.removeCallbacksAndMessages(null)
        workerThread?.quitSafely()
        workerHandler = null
        workerThread = null
        if (instance === this) {
            instance = null
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startForegroundCompat() {
        val notification = NotificationHelper.buildOngoingStatusNotification(
            this,
            StaffMonitorState.getSavedStatusCount(this),
            StaffMonitorState.getSavedStatusText(this)
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NotificationHelper.SERVICE_NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
            )
        } else {
            startForeground(NotificationHelper.SERVICE_NOTIFICATION_ID, notification)
        }
    }

    private fun stopCleanly() {
        isServiceRunning = false
        workerHandler?.removeCallbacksAndMessages(null)
        cancelInexactWatchdogs(this)
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
        stopSelf()
    }

    private fun scheduleInexactWatchdog() {
        try {
            val watchdogIntent = Intent(applicationContext, MonitorBootReceiver::class.java).apply {
                action = MonitorBootReceiver.ACTION_RESTART_MONITOR
            }
            val pi = PendingIntent.getBroadcast(
                applicationContext,
                2001,
                watchdogIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val am = applicationContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            am?.setInexactRepeating(
                AlarmManager.ELAPSED_REALTIME_WAKEUP,
                SystemClock.elapsedRealtime() + WATCHDOG_INTERVAL_MS,
                WATCHDOG_INTERVAL_MS,
                pi
            )
        } catch (e: Exception) {
            Log.w(TAG, "Watchdog schedule skipped: ${e.message}")
        }
    }

    private fun checkUnclaimedReminders() {
        if (!StaffMonitorState.isWithinOperatingHoursIst()) return
        val now = System.currentTimeMillis()
        val pending = StaffMonitorState.getPendingAlertsSnapshot(this)
        for (alert in pending) {
            val elapsed = now - alert.createdAtMs
            if (elapsed < REMINDER_INTERVAL_MS) continue
            if (elapsed > 2 * 60 * 60 * 1000L) {
                StaffMonitorState.removePendingAlert(this, alert.alertId)
                continue
            }
            val targetWave = (elapsed / REMINDER_INTERVAL_MS).toInt().coerceAtMost(MAX_REMINDER_WAVES)
            if (targetWave > alert.reminderWavesSent && targetWave >= 1) {
                StaffMonitorState.updatePendingAlertWave(this, alert.alertId, targetWave)
                NotificationHelper.showReminderAlert(
                    this,
                    alert.alertId,
                    alert.title,
                    alert.body,
                    targetWave
                )
                AlarmAudioManager.playReminderPing(this)
            }
        }
    }

    private fun performLightweightBackgroundCheck() {
        val token = StaffMonitorState.getStaffToken(this)
        if (token.isBlank()) return
        val baseUrl = StaffMonitorState.getBaseUrl(this)
        if (!MainActivity.isTrustedPortalUrl(baseUrl)) return

        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        val wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SMMStaff::BgSyncBurst")?.apply {
            setReferenceCounted(false)
            acquire(5_000L)
        }

        try {
            val role = StaffMonitorState.getShiftRole(this)
            if (role == "waiter") {
                pollWaiterBackground(baseUrl, token)
            } else {
                pollKitchenInBackground(baseUrl, token)
            }
        } finally {
            try {
                if (wakeLock?.isHeld == true) wakeLock.release()
            } catch (_: Exception) {
            }
        }
    }

    private fun postDineInJson(baseUrl: String, token: String, payload: JSONObject): JSONObject? {
        var conn: HttpURLConnection? = null
        return try {
            val url = URL("$baseUrl/api/dine-in")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("x-admin-token", token)
                connectTimeout = 6_000
                readTimeout = 6_000
                doOutput = true
            }
            val bytes = payload.toString().toByteArray(StandardCharsets.UTF_8)
            conn.outputStream.use { os: OutputStream ->
                os.write(bytes)
                os.flush()
            }
            val code = conn.responseCode
            if (code == 200) {
                val sb = StringBuilder()
                BufferedReader(InputStreamReader(conn.inputStream, StandardCharsets.UTF_8)).use { br ->
                    var line: String?
                    while (br.readLine().also { line = it } != null) sb.append(line)
                }
                JSONObject(sb.toString())
            } else {
                if (code == 401 || code == 403) {
                    authRejected = true
                    Log.w(TAG, "Background shift check unauthorized ($code); pausing until re-login")
                }
                null
            }
        } catch (e: Exception) {
            Log.w(TAG, "Background sync request failed: ${e.message}")
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun pollWaiterBackground(baseUrl: String, token: String) {
        val body = JSONObject().apply {
            put("action", "waiter_bootstrap")
            put("knownMenuVersion", knownMenuVersion)
        }
        val data = postDineInJson(baseUrl, token, body) ?: return
        val ver = data.optString("menuVersion", "").trim()
        if (ver.isNotEmpty()) knownMenuVersion = ver

        val myWaiterId = StaffMonitorState.getWaiterId(this)
        val sessions = data.optJSONArray("sessions") ?: JSONArray()
        val sessionMap = HashMap<String, JSONObject>()
        for (i in 0 until sessions.length()) {
            val s = sessions.optJSONObject(i) ?: continue
            val sid = s.optString("id", "")
            if (sid.isNotEmpty()) sessionMap[sid] = s
        }

        val items = data.optJSONArray("kotItems") ?: JSONArray()
        val now = System.currentTimeMillis()
        var readyCount = 0

        for (i in 0 until items.length()) {
            val it = items.optJSONObject(i) ?: continue
            val itemId = it.optString("id", "").trim()
            if (itemId.isEmpty()) continue
            val sesId = it.optString("session_id", "")
            val ses = sessionMap[sesId]
            val ownerId = it.optString("waiter_id", "").ifBlank { ses?.optString("waiter_id", "") ?: "" }
            if (myWaiterId.isNotEmpty() && ownerId != myWaiterId) continue

            val status = it.optString("item_status", "").lowercase()
            val isVoided = it.optBoolean("is_voided", false)
            val tableLabel = ses?.optString("table_label", "Table") ?: "Table"
            val itemName = it.optString("item_name", "Dish")
            val qty = it.optInt("qty", 1).coerceAtLeast(1)

            val readyAlertId = "ready-$itemId"
            if (!isVoided && status == "ready") {
                readyCount++
                val readyAtMs = parseIsoMillis(it.optString("ready_at", ""))
                val isRecent = readyAtMs > 0 && (now - readyAtMs) <= 90_000L
                val shouldFire = (!StaffMonitorState.isBackgroundSeeded && isRecent) ||
                    (StaffMonitorState.isBackgroundSeeded && !StaffMonitorState.isKnownBackgroundId(this, readyAlertId))
                if (shouldFire && !StaffMonitorState.isAcknowledged(this, readyAlertId)) {
                    triggerNativeUrgentAlert(
                        readyAlertId,
                        "Food Ready • Table $tableLabel",
                        "${qty}x $itemName ready to serve at pass",
                        "food_ready",
                        loopSound = true
                    )
                } else {
                    StaffMonitorState.markKnownBackgroundId(this, readyAlertId)
                }
            } else if (status == "served" || isVoided) {
                StaffMonitorState.acknowledgeAlert(this, readyAlertId)
                NotificationHelper.cancelAlertNotifications(this, readyAlertId)
            } else if (status == "cancelled" && it.optString("cancelled_by_role", "") != "waiter") {
                StaffMonitorState.acknowledgeAlert(this, readyAlertId)
                NotificationHelper.cancelAlertNotifications(this, readyAlertId)
                val cancelId = "cancel-$itemId"
                if (StaffMonitorState.isBackgroundSeeded &&
                    !StaffMonitorState.isKnownBackgroundId(this, cancelId) &&
                    !StaffMonitorState.isAcknowledged(this, cancelId)
                ) {
                    triggerNativeUrgentAlert(
                        cancelId,
                        "Item Cancelled • Table $tableLabel",
                        "${qty}x $itemName was cancelled",
                        "cancel",
                        loopSound = true
                    )
                } else {
                    StaffMonitorState.markKnownBackgroundId(this, cancelId)
                }
            }
        }

        StaffMonitorState.isBackgroundSeeded = true
        val statusText = if (readyCount > 0) {
            "SMM Waiter Active • $readyCount Ready to Serve"
        } else {
            "SMM Waiter Active • Shift Connected"
        }
        StaffMonitorState.saveOngoingStatus(this, readyCount, statusText)
        NotificationHelper.updateOngoingStatus(this, readyCount, statusText)
    }

    private fun pollKitchenInBackground(baseUrl: String, token: String) {
        val body = JSONObject().apply { put("action", "kitchen_in_bootstrap") }
        val data = postDineInJson(baseUrl, token, body) ?: return
        val now = System.currentTimeMillis()
        var activeTickets = 0

        // 1. Dine-In sessions & cancelled unack KOT items
        val sessions = data.optJSONArray("sessions") ?: JSONArray()
        val kotItems = data.optJSONArray("kotItems") ?: JSONArray()
        val activeSesIds = HashSet<String>()
        val pendingSesIds = HashSet<String>()

        for (i in 0 until kotItems.length()) {
            val it = kotItems.optJSONObject(i) ?: continue
            val itemId = it.optString("id", "").trim()
            val sesId = it.optString("session_id", "").trim()
            val status = it.optString("item_status", "").lowercase()
            val isVoided = it.optBoolean("is_voided", false)
            if (!isVoided && (status == "pending" || status == "preparing") && sesId.isNotEmpty()) {
                activeSesIds.add(sesId)
                if (status == "pending") {
                    pendingSesIds.add(sesId)
                }
            }
            if (status == "cancelled" && itemId.isNotEmpty()) {
                val cancelId = "cancel-$itemId"
                if (it.optString("cancel_acknowledged_at", "").isNotBlank()) {
                    StaffMonitorState.acknowledgeAlert(this, cancelId)
                    NotificationHelper.cancelAlertNotifications(this, cancelId)
                } else if (StaffMonitorState.isBackgroundSeeded &&
                    !StaffMonitorState.isKnownBackgroundId(this, cancelId) &&
                    !StaffMonitorState.isAcknowledged(this, cancelId)
                ) {
                    val qty = it.optInt("qty", 1).coerceAtLeast(1)
                    val name = it.optString("item_name", "Item")
                    triggerNativeUrgentAlert(
                        cancelId,
                        "ITEM CANCELLED",
                        "${qty}x $name — stop cooking & acknowledge",
                        "cancel",
                        loopSound = true
                    )
                } else {
                    StaffMonitorState.markKnownBackgroundId(this, cancelId)
                }
            }
        }

        for (i in 0 until sessions.length()) {
            val ses = sessions.optJSONObject(i) ?: continue
            val sesId = ses.optString("id", "").trim()
            if (sesId.isEmpty() || !activeSesIds.contains(sesId)) continue
            activeTickets++
            val round = ses.optInt("current_round", 1).coerceAtLeast(1)
            val alertId = "dinein-$sesId-r$round"
            if (!pendingSesIds.contains(sesId)) {
                StaffMonitorState.acknowledgeAlert(this, alertId)
                NotificationHelper.cancelAlertNotifications(this, alertId)
                continue
            }
            val tableLabel = ses.optString("table_label", "Table")
            val lastKotMs = parseIsoMillis(ses.optString("last_kot_at", ses.optString("created_at", "")))
            val isRecent = lastKotMs > 0 && (now - lastKotMs) <= 90_000L
            val shouldFire = (!StaffMonitorState.isBackgroundSeeded && isRecent) ||
                (StaffMonitorState.isBackgroundSeeded && !StaffMonitorState.isKnownBackgroundId(this, alertId))
            if (shouldFire && !StaffMonitorState.isAcknowledged(this, alertId)) {
                triggerNativeUrgentAlert(
                    alertId,
                    "New Dine-In KOT • Table $tableLabel",
                    "Round $round ticket ready in Kitchen Inside",
                    "new_ticket",
                    loopSound = true
                )
            } else {
                StaffMonitorState.markKnownBackgroundId(this, alertId)
            }
        }

        // 2. Delivery orders
        val deliveryOrders = data.optJSONArray("deliveryOrders") ?: JSONArray()
        for (i in 0 until deliveryOrders.length()) {
            val ord = deliveryOrders.optJSONObject(i) ?: continue
            val ordId = ord.optString("id", "").trim()
            val status = ord.optString("status", "").lowercase()
            if (ordId.isEmpty()) continue
            val alertId = "delivery-$ordId"
            if (status != "accepted") {
                StaffMonitorState.acknowledgeAlert(this, alertId)
                NotificationHelper.cancelAlertNotifications(this, alertId)
            }
            if (status != "accepted" && status != "cooking") continue
            activeTickets++
            if (status == "accepted") {
                val createdMs = parseIsoMillis(ord.optString("created_at", ""))
                val isRecent = createdMs > 0 && (now - createdMs) <= 90_000L
                val shouldFire = (!StaffMonitorState.isBackgroundSeeded && isRecent) ||
                    (StaffMonitorState.isBackgroundSeeded && !StaffMonitorState.isKnownBackgroundId(this, alertId))
                if (shouldFire && !StaffMonitorState.isAcknowledged(this, alertId)) {
                    val cust = ord.optString("customer_name", "Online Guest")
                    triggerNativeUrgentAlert(
                        alertId,
                        "New Delivery Ticket #${ordId.takeLast(6)}",
                        "$cust • Ready to pack in Kitchen Inside",
                        "new_ticket",
                        loopSound = true
                    )
                } else {
                    StaffMonitorState.markKnownBackgroundId(this, alertId)
                }
            }
        }

        // 3. Parcel orders
        val parcelOrders = data.optJSONArray("parcelOrders") ?: JSONArray()
        for (i in 0 until parcelOrders.length()) {
            val prc = parcelOrders.optJSONObject(i) ?: continue
            val prcId = prc.optString("id", "").trim()
            val status = prc.optString("status", "").lowercase()
            if (prcId.isEmpty()) continue
            val alertId = "parcel-$prcId"
            if (status != "pending") {
                StaffMonitorState.acknowledgeAlert(this, alertId)
                NotificationHelper.cancelAlertNotifications(this, alertId)
            }
            if (status != "pending" && status != "preparing") continue
            activeTickets++
            if (status == "pending") {
                val createdMs = parseIsoMillis(prc.optString("created_at", ""))
                val isRecent = createdMs > 0 && (now - createdMs) <= 90_000L
                val shouldFire = (!StaffMonitorState.isBackgroundSeeded && isRecent) ||
                    (StaffMonitorState.isBackgroundSeeded && !StaffMonitorState.isKnownBackgroundId(this, alertId))
                if (shouldFire && !StaffMonitorState.isAcknowledged(this, alertId)) {
                    val code = prc.optString("order_code", prc.optString("token", prcId))
                    triggerNativeUrgentAlert(
                        alertId,
                        "New Parcel Ticket #$code",
                        "Walk-in parcel waiting for preparation",
                        "new_ticket",
                        loopSound = true
                    )
                } else {
                    StaffMonitorState.markKnownBackgroundId(this, alertId)
                }
            }
        }

        StaffMonitorState.isBackgroundSeeded = true
        val statusText = if (activeTickets > 0) {
            "SMM Kitchen Live • $activeTickets Active Ticket${if (activeTickets == 1) "" else "s"}"
        } else {
            "SMM Kitchen Live • Listening for Tickets"
        }
        StaffMonitorState.saveOngoingStatus(this, activeTickets, statusText)
        NotificationHelper.updateOngoingStatus(this, activeTickets, statusText)
    }

    private fun triggerNativeUrgentAlert(
        alertId: String,
        title: String,
        body: String,
        type: String,
        loopSound: Boolean
    ) {
        if (StaffMonitorState.isAcknowledged(this, alertId) || StaffMonitorState.isSilenced(this, alertId)) {
            return
        }
        StaffMonitorState.registerActiveAlert(this, alertId, title, body, type)
        NotificationHelper.showUrgentAlert(this, alertId, title, body, type)
        AlarmAudioManager.startAlarm(this, type, loopSound)
    }

    private fun parseIsoMillis(raw: String): Long {
        val clean = raw.trim()
        if (clean.isEmpty()) return 0L
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                try {
                    OffsetDateTime.parse(clean).toInstant().toEpochMilli()
                } catch (_: Exception) {
                    Instant.parse(clean).toEpochMilli()
                }
            } else {
                0L
            }
        } catch (_: Exception) {
            0L
        }
    }
}
