package `in`.foodbliz.smm.staff

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Handles 1-tap `Stop Alarm` and reminder dismiss actions directly from the notification shade
 * without requiring staff to unlock or navigate inside the app.
 */
class AlarmActionReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_STOP_ALARM = "in.foodbliz.smm.staff.ACTION_STOP_ALARM"
        const val ACTION_DISMISS_REMINDER = "in.foodbliz.smm.staff.ACTION_DISMISS_REMINDER"
    }

    override fun onReceive(context: Context?, intent: Intent?) {
        if (context == null || intent == null) return
        val appCtx = context.applicationContext
        val action = intent.action ?: return
        val alertId = intent.getStringExtra("alert_id").orEmpty().trim()
        val notifId = intent.getIntExtra("notif_id", -1)

        when (action) {
            ACTION_STOP_ALARM -> {
                AlarmAudioManager.stopAlarm(appCtx)
                val silenced = StaffMonitorState.silenceRinging(appCtx, alertId)
                if (alertId.isNotEmpty()) {
                    NotificationHelper.cancelUrgentNotification(appCtx, alertId)
                }
                for (id in silenced) {
                    NotificationHelper.cancelUrgentNotification(appCtx, id)
                }
                if (notifId != -1) {
                    val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    nm?.cancel(notifId)
                }
                MainActivity.notifyWebViewAlarmStopped(alertId)
            }

            ACTION_DISMISS_REMINDER -> {
                if (notifId != -1) {
                    val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    nm?.cancel(notifId)
                }
                if (!StaffMonitorState.hasActiveRinging()) {
                    AlarmAudioManager.stopAlarm(appCtx)
                }
            }
        }
    }
}
