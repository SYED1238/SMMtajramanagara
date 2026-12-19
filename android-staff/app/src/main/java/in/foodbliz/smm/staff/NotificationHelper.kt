package `in`.foodbliz.smm.staff

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Manages SMM notification channels (`smm_urgent_alarms`, `smm_reminders`, `smm_live_status`)
 * and builds heads-up notifications with 1-tap Stop Alarm & Open actions.
 */
object NotificationHelper {
    const val CHANNEL_URGENT_ALARMS = "smm_urgent_alarms"
    const val CHANNEL_REMINDERS = "smm_reminders"
    const val CHANNEL_LIVE_STATUS = "smm_live_status"
    const val SERVICE_NOTIFICATION_ID = 1001

    private const val ACTION_STOP_ALARM = "in.foodbliz.smm.staff.ACTION_STOP_ALARM"
    private const val ACTION_DISMISS_REMINDER = "in.foodbliz.smm.staff.ACTION_DISMISS_REMINDER"

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val isKitchen = BuildConfig.APP_ROLE == "kitchen-in"

        val urgentSoundUri = Uri.parse(
            "android.resource://${context.packageName}/${if (isKitchen) R.raw.alarm_ticket else R.raw.alarm_ready}"
        )
        val reminderSoundUri = Uri.parse(
            "android.resource://${context.packageName}/${R.raw.alarm_ready}"
        )

        val ringtoneAttrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        val urgentChannel = NotificationChannel(
            CHANNEL_URGENT_ALARMS,
            if (isKitchen) "SMM Kitchen Urgent Alarms" else "SMM Waiter Food Ready & Alerts",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = if (isKitchen) {
                "Heads-up alarms for new kitchen tickets, cancellations, and urgent stock alerts"
            } else {
                "Heads-up alerts when dishes are ready at the pass or cancelled by kitchen"
            }
            enableLights(true)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 450, 200, 450, 200, 650)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setShowBadge(true)
            setSound(urgentSoundUri, ringtoneAttrs)
        }

        val reminderChannel = NotificationChannel(
            CHANNEL_REMINDERS,
            "SMM 5-Minute Unclaimed Reminders",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "5-minute reminders for unacknowledged tickets or unpicked ready dishes"
            enableLights(true)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 300, 150, 300)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setShowBadge(true)
            setSound(reminderSoundUri, ringtoneAttrs)
        }

        val statusChannel = NotificationChannel(
            CHANNEL_LIVE_STATUS,
            "SMM Active Shift Status",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Persistent shift connection and active ticket count indicator"
            setShowBadge(false)
            setSound(null, null)
        }

        nm.createNotificationChannel(urgentChannel)
        nm.createNotificationChannel(reminderChannel)
        nm.createNotificationChannel(statusChannel)
    }

    fun canPostNotifications(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return false
            }
        }
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        return nm == null || nm.areNotificationsEnabled()
    }

    fun showUrgentAlert(
        context: Context,
        alertId: String,
        title: String,
        body: String,
        type: String
    ) {
        ensureChannels(context)
        if (!canPostNotifications(context)) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

        val notifId = stableNotifId("urgent:$alertId")
        val reqSlot = notifId and 0x0FFFFFFF
        val flags = pendingFlags()

        val openIntent = Intent(context, MainActivity::class.java).apply {
            action = ACTION_STOP_ALARM
            putExtra("alert_id", alertId)
            putExtra("notif_id", notifId)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val openPending = PendingIntent.getActivity(context, 0x10000000 or reqSlot, openIntent, flags)

        val stopIntent = Intent(context, AlarmActionReceiver::class.java).apply {
            action = ACTION_STOP_ALARM
            putExtra("alert_id", alertId)
            putExtra("notif_id", notifId)
        }
        val stopPending = PendingIntent.getBroadcast(context, 0x20000000 or reqSlot, stopIntent, flags)

        val openLabel = if (BuildConfig.APP_ROLE == "kitchen-in") "Open Kitchen" else "Open Table"

        val builder = NotificationCompat.Builder(context, CHANNEL_URGENT_ALARMS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title.ifBlank { context.getString(R.string.app_name) })
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(if (type == "cancel" || type == "new_ticket") NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setSilent(true)
            .setContentIntent(openPending)
            .setDeleteIntent(stopPending)
            .addAction(android.R.drawable.ic_media_pause, "Stop Alarm", stopPending)
            .addAction(android.R.drawable.ic_menu_view, openLabel, openPending)

        nm.notify(notifId, builder.build())
    }

    fun showReminderAlert(
        context: Context,
        alertId: String,
        title: String,
        body: String,
        wave: Int
    ) {
        ensureChannels(context)
        if (!canPostNotifications(context)) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

        val notifId = stableNotifId("reminder:$alertId:$wave")
        val reqSlot = notifId and 0x0FFFFFFF
        val flags = pendingFlags()

        val openIntent = Intent(context, MainActivity::class.java).apply {
            action = ACTION_STOP_ALARM
            putExtra("alert_id", alertId)
            putExtra("notif_id", notifId)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val openPending = PendingIntent.getActivity(context, 0x30000000 or reqSlot, openIntent, flags)

        val stopIntent = Intent(context, AlarmActionReceiver::class.java).apply {
            action = ACTION_STOP_ALARM
            putExtra("alert_id", alertId)
            putExtra("notif_id", notifId)
        }
        val stopPending = PendingIntent.getBroadcast(context, 0x40000000 or reqSlot, stopIntent, flags)

        val openLabel = if (BuildConfig.APP_ROLE == "kitchen-in") "Open Kitchen" else "Open Table"
        val elapsedMins = wave * 5
        val remTitle = "Reminder (${elapsedMins}m) • $title"

        val builder = NotificationCompat.Builder(context, CHANNEL_REMINDERS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(remTitle)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setSilent(true)
            .setContentIntent(openPending)
            .setDeleteIntent(stopPending)
            .addAction(android.R.drawable.ic_media_pause, "Stop Alarm", stopPending)
            .addAction(android.R.drawable.ic_menu_view, openLabel, openPending)

        nm.notify(notifId, builder.build())
    }

    fun buildOngoingStatusNotification(
        context: Context,
        activeCount: Int,
        statusText: String
    ): Notification {
        ensureChannels(context)
        val openIntent = Intent(context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val openPending = PendingIntent.getActivity(context, 100, openIntent, pendingFlags())
        val isKitchen = BuildConfig.APP_ROLE == "kitchen-in"

        val resolvedTitle = if (statusText.isNotBlank()) {
            statusText.trim()
        } else if (isKitchen) {
            if (activeCount > 0) {
                "SMM Kitchen Live • $activeCount Active Ticket${if (activeCount == 1) "" else "s"}"
            } else {
                "SMM Kitchen Live • Listening for Tickets"
            }
        } else {
            if (activeCount > 0) {
                "SMM Waiter Active • $activeCount Ready to Serve"
            } else {
                "SMM Waiter Active • Shift Connected"
            }
        }

        val subtitle = if (!StaffMonitorState.isWithinOperatingHoursIst()) {
            "Night quiet window (03:00–09:00 IST)"
        } else if (StaffMonitorState.isAppInForeground) {
            "Live Realtime active • Instant native alerts"
        } else {
            "Background shift monitor active"
        }

        return NotificationCompat.Builder(context, CHANNEL_LIVE_STATUS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(resolvedTitle)
            .setContentText(subtitle)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openPending)
            .build()
    }

    fun updateOngoingStatus(context: Context, activeCount: Int, statusText: String) {
        if (!canPostNotifications(context)) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.notify(
            SERVICE_NOTIFICATION_ID,
            buildOngoingStatusNotification(context, activeCount, statusText)
        )
    }

    fun cancelUrgentNotification(context: Context, alertId: String) {
        if (alertId.isBlank()) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.cancel(stableNotifId("urgent:$alertId"))
    }

    fun cancelAlertNotifications(context: Context, alertId: String) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.cancel(stableNotifId("urgent:$alertId"))
        for (wave in 1..6) {
            nm.cancel(stableNotifId("reminder:$alertId:$wave"))
        }
    }

    fun stableNotifId(key: String): Int {
        val h = key.hashCode() and 0x7FFFFFFF
        return if (h == SERVICE_NOTIFICATION_ID || h == 0) h + 2048 else h
    }

    private fun pendingFlags(): Int {
        return PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    }
}
