package app.drift.workspace

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the connection to the user's computers while the app is closed, so that news arrive without
 * a push service of another company in between. The connections themselves belong to DriftApp.
 */
class LinkService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val app = application as DriftApp
        ServiceCompat.startForeground(this, Notices.SERVICE_ID, app.notices.running(app.pcs.value), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        if (!app.saved.value.settings.background) stopSelf()
        return START_STICKY
    }

    companion object {
        var on = false
            private set
        fun set(context: Context, want: Boolean) {
            if (want == on) return
            val i = Intent(context, LinkService::class.java)
            // Android refuses a start from the background; the next time the app is opened it works.
            if (want) runCatching { ContextCompat.startForegroundService(context, i) }.onSuccess { on = true } else { context.stopService(i); on = false }
        }
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // Creating the process has already started what the settings ask for.
        (context.applicationContext as DriftApp).pcs.value
    }
}
