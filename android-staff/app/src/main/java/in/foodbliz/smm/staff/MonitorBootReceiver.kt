package `in`.foodbliz.smm.staff

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Restarts OrderMonitorService across boot, app update, or inexact keep-alive tick
 * strictly if an active logged-in staff shift is persisted.
 */
class MonitorBootReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_RESTART_MONITOR = "in.foodbliz.smm.staff.ACTION_RESTART_MONITOR"
    }

    override fun onReceive(context: Context?, intent: Intent?) {
        if (context == null) return
        val appCtx = context.applicationContext
        if (!StaffMonitorState.isShiftActive(appCtx)) {
            return
        }
        if (StaffMonitorState.getStaffToken(appCtx).isBlank()) {
            return
        }
        OrderMonitorService.startForShift(appCtx)
    }
}
