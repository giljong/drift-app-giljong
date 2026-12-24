package app.drift.workspace

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews
import app.drift.workspace.link.Conn

/** Home screen: how many decisions wait, how many tasks are at work, and whether that is current. */
class DriftWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = update(context, (context.applicationContext as DriftApp).pcs.value)

    companion object {
        fun update(context: Context, list: List<PcView>) {
            val m = AppWidgetManager.getInstance(context)
            val ids = m.getAppWidgetIds(ComponentName(context, DriftWidget::class.java))
            if (ids.isEmpty()) return
            val online = list.filter { it.state.conn == Conn.Online }
            val v = RemoteViews(context.packageName, R.layout.widget).apply {
                setTextViewText(R.id.waiting, if (online.isEmpty()) "–" else online.sumOf { it.state.snapshot.decisions.size }.toString())
                setTextViewText(R.id.running, if (online.isEmpty()) "–" else online.sumOf { p -> p.state.snapshot.rows.count { !it.finished } }.toString())
                setTextViewText(R.id.state, when {
                    list.isEmpty() -> context.getString(R.string.no_pc)
                    online.isEmpty() -> context.getString(R.string.running_none)
                    else -> context.getString(R.string.widget_state, online.size, list.size)
                })
                fun open(uri: String) = PendingIntent.getActivity(context, uri.hashCode(), Intent(Intent.ACTION_VIEW, Uri.parse(uri), context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                setOnClickPendingIntent(R.id.ask, open("drift://decisions"))
                setOnClickPendingIntent(R.id.work, open("drift://tasks"))
                setOnClickPendingIntent(R.id.add, open("drift://new"))
            }
            m.updateAppWidget(ids, v)
        }
    }
}
