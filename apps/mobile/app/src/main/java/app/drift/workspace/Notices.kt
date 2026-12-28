package app.drift.workspace

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import app.drift.workspace.link.Alert
import app.drift.workspace.link.Conn
import app.drift.workspace.link.Pc
import app.drift.workspace.team.Space
import app.drift.workspace.team.TeamNotice

/** Notifications are made on the phone from what the user's own computer or server says. */
class Notices(private val app: Context) {
    private val nm = NotificationManagerCompat.from(app)
    /** pc → task → decision it was about, to take a notification away once somebody answered. */
    private val open = Asked()
    private var lastRunning = ""

    init {
        fun channel(id: String, name: Int, importance: Int) = NotificationChannel(id, app.getString(name), importance).apply { lockscreenVisibility = Notification.VISIBILITY_PRIVATE }
        app.getSystemService(NotificationManager::class.java).createNotificationChannels(
            listOf(
                channel(ASK, R.string.channel_ask, NotificationManager.IMPORTANCE_HIGH),
                channel(NEWS, R.string.channel_news, NotificationManager.IMPORTANCE_DEFAULT),
                channel(TEAM, R.string.channel_team, NotificationManager.IMPORTANCE_DEFAULT),
                channel(LINK, R.string.channel_link, NotificationManager.IMPORTANCE_MIN).apply { setShowBadge(false) },
            )
        )
    }

    private fun intent(uri: String): PendingIntent = PendingIntent.getActivity(
        app, 0, Intent(Intent.ACTION_VIEW, Uri.parse(uri), app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun build(channel: String, title: String, text: String, uri: String, sub: String? = null): NotificationCompat.Builder {
        // On a locked screen only that there is something.
        val hidden = NotificationCompat.Builder(app, channel).setSmallIcon(R.drawable.ic_notice).setContentTitle(app.getString(R.string.app_name)).setContentText(app.getString(R.string.notice_hidden)).build()
        return NotificationCompat.Builder(app, channel).setSmallIcon(R.drawable.ic_notice).setContentTitle(title).setContentText(text).setSubText(sub)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text)).setContentIntent(intent(uri)).setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(hidden)
    }
    private fun show(tag: String, n: Notification) {
        if (ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED || android.os.Build.VERSION.SDK_INT < 33) runCatching { nm.notify(tag, 1, n) }
    }

    /** [quiet]: the user is in the app and sees it there. Only a notification that is still up is brought up to date. */
    fun alert(pc: Pc, a: Alert, quiet: Boolean = false) {
        val asks = a.kind in ASKING
        val tag = "${pc.id}/${a.taskId}"
        if (quiet && !open.has(tag)) return
        if (asks) open.add(tag, System.currentTimeMillis())
        // One notification per task: the newest news about it, not a pile.
        show(tag, build(if (asks) ASK else NEWS, a.title, a.text, link(pc.id, a.taskId), pc.name).setWhen(a.at).setShowWhen(true).setSilent(quiet).build())
    }

    fun team(space: Space?, n: TeamNotice, who: String) {
        val s = (app as DriftApp).saved.value.settings
        if (app.visible || "team" in s.off) return
        val by = n.actor.agent?.let { "$who · $it" } ?: who
        show("team/${n.taskId ?: n.workspaceId}", build(TEAM, app.getString(newsOf(n.kind), by), n.text, "drift://team/${n.workspaceId}/${n.taskId.orEmpty()}", space?.name).setWhen(n.at).build())
    }

    fun lost(pc: Pc, removed: Boolean) = show("${pc.id}/link", build(NEWS, pc.name, app.getString(if (removed) R.string.notice_removed else R.string.notice_lost), "drift://settings").build())
    fun update(version: String) = show("update", build(NEWS, app.getString(R.string.update_there, version), app.getString(R.string.update_open), "drift://settings").build())
    fun back(pc: Pc) = nm.cancel("${pc.id}/link", 1)
    fun clear(pc: String) {
        nm.cancel("$pc/link", 1)
        open.drop("$pc/").forEach { nm.cancel(it, 1) }
    }

    fun running(list: List<PcView>): Notification {
        val online = list.count { it.state.conn == Conn.Online }
        val waiting = list.filter { it.state.conn == Conn.Online }.sumOf { it.state.snapshot.decisions.size }
        val text = when {
            list.isEmpty() -> app.getString(R.string.running_team)
            online == 0 -> app.getString(R.string.running_none)
            else -> app.getString(R.string.running_some, online, list.size, waiting)
        }
        return NotificationCompat.Builder(app, LINK).setSmallIcon(R.drawable.ic_notice).setContentTitle(text).setContentIntent(intent("drift://tasks")).setOngoing(true).setSilent(true).setShowWhen(false).build().also { lastRunning = text }
    }

    /** Decisions answered elsewhere take their notification with them. */
    fun follow(list: List<PcView>) {
        for (p in list) if (p.state.conn == Conn.Online) {
            val waiting = p.state.snapshot.decisions.mapTo(HashSet()) { "${p.pc.id}/${it.taskId}" }
            // After a service restart Android may still hold notifications absent from memory.
            app.getSystemService(NotificationManager::class.java).activeNotifications
                .filter { it.notification.channelId == ASK && it.tag?.startsWith("${p.pc.id}/") == true && !open.has(it.tag) && it.tag !in waiting }
                .forEach { nm.cancel(it.tag, it.id) }
            open.gone("${p.pc.id}/", waiting, System.currentTimeMillis()).forEach { nm.cancel(it, 1) }
        }
        val before = lastRunning
        val n = running(list)
        if (list.isNotEmpty() && lastRunning != before) status(n)
    }

    /** Also when the app comes to the front: Android drops what is posted before the user allows notifications. */
    fun status(n: Notification = running((app as DriftApp).pcs.value)) {
        if (LinkService.on) runCatching { @Suppress("MissingPermission") nm.notify(SERVICE_ID, n) }
    }

    companion object {
        const val SERVICE_ID = 7
        const val ASK = "ask"
        const val NEWS = "news"
        const val TEAM = "team"
        const val LINK = "link"
        val ASKING = setOf("approval", "question", "qa", "needsUser", "limit", "origin")
        fun link(pc: String, task: String) = "drift://task/$pc/$task"
    }
}

fun newsOf(kind: String): Int = when (kind) {
    "assigned" -> R.string.news_assigned
    "status" -> R.string.news_status
    "result" -> R.string.news_result
    else -> R.string.news_message
}

/**
 * Notifications that ask for something, until it is answered. The news of a question can arrive
 * before the list that contains it, so only what was on the list, or never got there, counts as answered.
 */
class Asked {
    private class Entry(val at: Long, var listed: Boolean = false)
    private val all = HashMap<String, Entry>()

    @Synchronized fun add(tag: String, now: Long) { all[tag] = Entry(now) }
    @Synchronized fun has(tag: String): Boolean = tag in all
    @Synchronized fun drop(prefix: String): List<String> = all.keys.filter { it.startsWith(prefix) }.onEach { all.remove(it) }
    @Synchronized fun gone(prefix: String, waiting: Set<String>, now: Long): List<String> {
        for ((k, e) in all) if (k in waiting) e.listed = true
        return all.filter { (k, e) -> k.startsWith(prefix) && k !in waiting && (e.listed || now - e.at > 10_000) }.keys.toList().onEach { all.remove(it) }
    }
}
