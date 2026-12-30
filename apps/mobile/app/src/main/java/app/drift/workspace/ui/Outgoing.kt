package app.drift.workspace.ui

import android.content.SharedPreferences
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.setValue
import app.drift.workspace.link.LinkError
import app.drift.workspace.link.Stamp
import app.drift.workspace.link.json
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

enum class SendState { Waiting, Sending, /** The computer has it; the conversation does not show it yet. */ Accepted, Failed }

/** A message that was sent on this phone, until the conversation shows it. */
@Serializable
data class Outgoing(val id: String, val text: String, val files: List<String> = emptyList(), val mode: String = "auto", val state: SendState = SendState.Waiting, val error: String = "", /** It failed, but the computer may have it all the same. */ val unsure: Boolean = false,
    /** When it was written, and for which computer's list. None: an older computer, or an older app wrote it. */ val made: Stamp? = null,
    /** It may have been done already, so it can only go out as something new. */ val renew: Boolean = false,
    /** Refused for good: only its words can still be used. */ val over: Boolean = false,
    /** When the user said again that they still want it. Holds for ten minutes: it may wait behind another one for days. */ val sure: Long = 0)

private const val SURE_MS = 10 * 60_000L

private val OVER = setOf("request_expired", "request_conflict")

/**
 * What was sent to one task. The screen shows it at once and the field is free again; here it goes out one after
 * another. What could not be sent stays, with its id, so that another try is never a second instruction. Nothing goes
 * out by itself once it has failed: by then it may not be what the user wants any more.
 */
class OutgoingBox(private val scope: CoroutineScope, left: List<Outgoing>, private val keep: (List<Outgoing>) -> Unit, private val why: (Exception) -> String, private val unsure: (Exception) -> Boolean = { false }, private val stamp: () -> Stamp? = { null }, private val now: () -> Long = System::currentTimeMillis, private val send: suspend (Outgoing) -> Unit) {
    val items = mutableStateListOf<Outgoing>()
    /** Counts what was answered, one way or the other: a reason to read the task again. */
    var settled by mutableIntStateOf(0)
        private set
    private var closed = false

    init {
        items.addAll(left)
    }

    fun add(text: String, files: List<File>, mode: String): Boolean {
        if (text.isBlank() && files.isEmpty()) return false
        items += Outgoing(UUID.randomUUID().toString(), text, files.map { it.path }, mode, made = stamp())
        save()
        pump()
        return true
    }

    /** The user wants it now, however old it is. */
    fun retry(id: String) = change(id, SendState.Failed) {
        val again = it.copy(state = SendState.Waiting, error = "", unsure = false, renew = false)
        if (it.over) it else if (it.renew) again.copy(id = UUID.randomUUID().toString(), made = stamp(), sure = 0) else again.copy(sure = now())
    }

    /** Takes back what has not gone out. */
    fun take(id: String): Outgoing? {
        val item = items.find { it.id == id && (it.state == SendState.Failed || it.state == SendState.Waiting) } ?: return null
        items -= item
        save()
        pump()
        return item
    }

    fun acceptedIds(): Set<String> = items.filter { it.state == SendState.Accepted }.map { it.id }.toSet()
    /** The conversation was read again after these had arrived. */
    fun shown(ids: Set<String>) { if (ids.isNotEmpty()) items.removeAll { it.id in ids } }

    fun failedIds(): List<String> = items.filter { it.state == SendState.Failed }.map { it.id }
    /** The task was read and has these. What seemed lost and is among them only lost its answer; the others go on. */
    fun arrived(ids: Set<String>) {
        if (!items.any { it.state == SendState.Failed && it.id in ids }) return
        items.replaceAll { if (it.state == SendState.Failed && it.id in ids) it.copy(state = SendState.Accepted, error = "", unsure = false) else it }
        settled++
        save()
        pump()
    }
    /** Its computer was removed: nothing of it is written down again, and nothing more goes out. */
    fun close() {
        closed = true
        items.clear()
    }

    private fun change(id: String, from: SendState, f: (Outgoing) -> Outgoing) {
        val at = items.indexOfFirst { it.id == id && it.state == from }
        if (at < 0) return
        items[at] = f(items[at])
        save()
        pump()
    }

    private fun save() { if (!closed) keep(items.filter { it.state != SendState.Accepted }) }

    private fun pump() {
        // A failed one holds up those behind it: they must not overtake it.
        val next = items.firstOrNull { it.state != SendState.Accepted } ?: return
        if (next.state != SendState.Waiting) return
        val out = next.copy(state = SendState.Sending)
        items[items.indexOf(next)] = out
        scope.launch {
            try {
                send(out.copy(made = out.made?.copy(confirmed = out.sure > 0 && now() - out.sure <= SURE_MS)))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                change(out.id, SendState.Sending) { it.copy(state = SendState.Failed, error = why(e), unsure = unsure(e), renew = (e as? LinkError)?.renew == true, over = (e as? LinkError)?.code in OVER) }
                settled++
                return@launch
            }
            settled++
            change(out.id, SendState.Sending) { it.copy(state = SendState.Accepted) }
        }
    }
}

/** The boxes of all tasks. They outlive their screens, and what is in them outlives the app. */
class OutgoingBoxes(private val prefs: SharedPreferences, private val scope: CoroutineScope, private val interrupted: () -> String, private val why: (Exception) -> String, private val unsure: (Exception) -> Boolean, private val stamp: (pc: String) -> Stamp?, private val send: suspend (pc: String, task: String, Outgoing) -> Unit) {
    private val boxes = HashMap<String, OutgoingBox>()

    fun of(pc: String, task: String): OutgoingBox = boxes.getOrPut("$pc/$task") {
        val key = "$pc/$task"
        val left = runCatching { json.decodeFromString<List<Outgoing>>(prefs.getString(key, null) ?: "[]") }.getOrDefault(emptyList())
        OutgoingBox(scope, left.map(::afterRestart), { l -> prefs.edit().run { if (l.isEmpty()) remove(key) else putString(key, json.encodeToString(l)) }.apply() }, why, unsure, { stamp(pc) }) { send(pc, task, it) }
    }
    /** The app was closed on the way: whether it arrived is not known, so the user decides. */
    private fun afterRestart(x: Outgoing) = if (x.state == SendState.Failed) x else x.copy(state = SendState.Failed, error = interrupted(), unsure = true)

    fun forget(pc: String) {
        boxes.filterKeys { it.startsWith("$pc/") }.forEach { (k, box) -> box.close(); boxes -= k }
        prefs.edit().apply { prefs.all.keys.filter { it.startsWith("$pc/") }.forEach(::remove) }.apply()
    }
}
