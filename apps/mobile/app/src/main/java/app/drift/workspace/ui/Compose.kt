package app.drift.workspace.ui

import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Switch
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material.icons.Icons
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import app.drift.workspace.DriftApp
import app.drift.workspace.PcView
import app.drift.workspace.R
import app.drift.workspace.link.NewOption
import app.drift.workspace.link.Profile
import app.drift.workspace.link.Folder
import app.drift.workspace.link.Choice
import app.drift.workspace.link.Conn
import app.drift.workspace.link.LinkError
import app.drift.workspace.team.TeamTask
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File
import app.drift.workspace.link.Stamp
import app.drift.workspace.link.json
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

/** A new task, kept while the user looks something up elsewhere. Text and files of other apps land here, too. */
class Draft {
    var text by mutableStateOf("")
    var files by mutableStateOf(emptyList<File>())
    var next by mutableStateOf("")
    var preparing by mutableStateOf(false)

    @Serializable
    data class Attempt(val pc: String, val folder: String, val goal: String, val profile: String,
                       val options: Map<String, String>, val attachments: List<String> = emptyList(),
                       val id: String = java.util.UUID.randomUUID().toString(), val made: Stamp? = null, /** It went out before. */ val tried: Boolean = false) {
        fun available(profiles: List<Profile>, folders: List<Folder>) =
            (profile.isEmpty() || profiles.any { it.id == profile && it.ready }) &&
                (folder.isEmpty() || folders.any { it.path == folder })
    }
    var pending by mutableStateOf<Attempt?>(null)
        private set

    fun begin(pc: String, folder: String, profile: String, options: Map<String, String>, made: Stamp? = null): String {
        val old = pending
        val goal = text.trim()
        val paths = files.map { it.path }
        val attempt = if (old != null && old.pc == pc && old.folder == folder && old.goal == goal)
            old.copy(profile = profile, options = options.toMap(), attachments = paths)
            else Attempt(pc, folder, goal, profile, options.toMap(), paths, made = made)
        pending = attempt
        preparing = true
        return attempt.id
    }

    fun missingFiles(selected: List<File> = files) = selected.filterNot { it.isFile && it.canRead() }
    fun saveAttempt() = pending?.let {
        json.encodeToString(if (preparing) it else it.copy(attachments = files.map(File::getPath)))
    }
    fun restoreAttempt(raw: String?) {
        pending = raw?.let { runCatching { json.decodeFromString<Attempt>(it) }.getOrNull() }
        files = pending?.attachments.orEmpty().map(::File)
    }

    /** When it was written. From the second try on, the user has said again that they want it. */
    fun stampOf(id: String): Stamp? = pending?.takeIf { it.id == id }?.let { it.made?.copy(confirmed = it.tried) }
    fun tried(id: String) { pending?.takeIf { it.id == id }?.let { pending = it.copy(tried = true) } }
    /** It may have been done under its number: the next try is a new request. */
    fun renew(id: String, made: Stamp?) { pending?.takeIf { it.id == id }?.let { pending = it.copy(id = java.util.UUID.randomUUID().toString(), made = made, tried = false) } }

    fun finish(id: String): String {
        if (pending?.id != id) return ""
        pending = null
        preparing = false
        return next.also { next = "" }
    }
}

private val CHOSEN = listSaver<SnapshotStateMap<String, String>, String>({ m -> m.flatMap { listOf(it.key, it.value) } }, { l -> mutableStateMapOf(*l.chunked(2).map { it[0] to it[1] }.toTypedArray()) })

@OptIn(ExperimentalLayoutApi::class)
/** `space` and `team`: a task of the team that one of the own AIs is to take. `uid`: an issue of another service instead, known to the only computer in `pcs`. */
@Composable
fun NewTask(app: DriftApp, pcs: List<PcView>, draft: Draft, space: String, team: TeamTask?, done: (String) -> Unit, open: (String) -> Unit, uid: String = "") {
    if (pcs.isEmpty()) return NoPc(open)
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val given = team != null || uid.isNotEmpty()
    val prior = if (given) null else draft.pending
    // In a project a new task is for that project.
    val last = remember { app.saved.value.settings.let { if (it.projectDir.isEmpty()) it else it.copy(lastPc = it.projectPc, lastFolder = it.projectDir) } }
    var pcId by rememberSaveable { mutableStateOf(prior?.pc ?: pcs.find { it.pc.id == last.lastPc && it.state.conn == Conn.Online }?.pc?.id ?: pcs.firstOrNull { it.state.conn == Conn.Online }?.pc?.id ?: pcs.first().pc.id) }
    val p = pcs.find { it.pc.id == pcId } ?: pcs.first()
    val missingPc = pcId != p.pc.id
    val snap = p.state.snapshot
    val issue = if (uid.isEmpty()) null else rememberIssue(p, uid).x
    var comments by rememberSaveable { mutableStateOf(true) }
    var attach by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val previous = prior?.takeIf { it.pc == pcId }
    var folder by rememberSaveable(pcId, issue?.dir) { mutableStateOf(previous?.folder ?: issue?.dir?.ifEmpty { null } ?: last.lastFolder) }
    var profile by rememberSaveable(pcId) { mutableStateOf(previous?.profile ?: last.lastProfile) }
    val folderNow = snap.folders.find { it.path == folder }
    val profileNow = snap.profiles.find { it.id == profile && it.ready }
        ?: if (previous != null) null else snap.profiles.find { it.id == snap.defaultProfile && it.ready } ?: snap.profiles.find { it.ready }
    val modes = snap.options.find { it.id == "mode" }?.choices.orEmpty()
    // The way of working stays as it was chosen last.
    val chosen = rememberSaveable(pcId, saver = CHOSEN) { mutableStateMapOf<String, String>().also { m ->
        if (previous != null) m.putAll(previous.options)
        else last.lastMode.ifEmpty { "chat" }.let { k -> if (modes.any { it.id == k }) m["mode"] = k }
    } }
    var words by rememberSaveable { mutableStateOf("") }
    val text = if (!given) draft.text else words
    fun type(s: String) { if (!given) draft.text = s else words = s }
    // The same words for the same place again, because the answer was lost: the computer makes no second task of it.
    var renewed by rememberSaveable { mutableStateOf(0) }
    val givenRequest = if (given) rememberSaveable(text, folder, pcId, renewed) { java.util.UUID.randomUUID().toString() } else null
    var busy by remember { mutableStateOf(false) }
    var takeOver by remember { mutableStateOf(false) }
    val online = p.state.conn == Conn.Online
    val tight = cramped()
    val retry = prior?.takeIf { draft.preparing }
    val attachments = retry?.attachments?.map(::File) ?: draft.files
    val missing = draft.missingFiles(attachments)
    val unavailable = missingPc || (previous != null &&
        !(retry ?: previous.copy(folder = folder, profile = profile)).available(snap.profiles, snap.folders))
    val warning = when {
        missing.isNotEmpty() -> stringResource(R.string.chat_missing_files, missing.joinToString { it.name })
        unavailable -> stringResource(R.string.chat_missing_target)
        else -> null
    }

    fun start(over: Boolean) {
        if (busy || warning != null) return
        val destination = retry?.folder ?: folderNow?.path.orEmpty()
        val agent = retry?.profile ?: profileNow?.id.orEmpty()
        val options = retry?.options ?: chosen.toMap()
        if (!given) {
            folder = destination
            profile = agent
        }
        val request = givenRequest ?: retry?.id ?: draft.begin(pcId, destination, agent, options, p.link.stamp())
        val made = if (given) null else draft.stampOf(request)
        busy = true
        scope.attempt(c, { busy = false }) {
            val args = buildMap<String, JsonElement> {
                put("goal", JsonPrimitive(retry?.goal ?: text.trim()))
                put("requestId", JsonPrimitive(request))
                if (destination.isNotEmpty()) put("folder", JsonPrimitive(destination))
                if (agent.isNotEmpty()) put("profileId", JsonPrimitive(agent))
                if (options.isNotEmpty()) put("options", JsonObject(options.mapValues { JsonPrimitive(it.value) }))
                put("files", p.link.uploadAll(attachments))
                if (team != null) put("team", JsonObject(mapOf("workspaceId" to JsonPrimitive(space), "taskId" to JsonPrimitive(team.id), "userId" to JsonPrimitive(app.saved.value.team?.user?.id.orEmpty()))))
                if (over) put("takeOver", JsonPrimitive(true))
                if (uid.isNotEmpty()) { put("uid", JsonPrimitive(uid)); put("start", JsonPrimitive(true)); put("comments", JsonPrimitive(comments)); put("attach", JsonArray(attach.map(::JsonPrimitive))) }
            }
            try {
                val r = p.link.command(if (uid.isEmpty()) "create" else "issue", args, made)
                val id = (r["id"] as JsonPrimitive).content
                if (!given && draft.pending?.id != request) return@attempt
                app.settings { it.copy(lastPc = p.pc.id, lastFolder = folder, lastProfile = profile, lastMode = if (modes.isEmpty()) it.lastMode else chosen["mode"].orEmpty().ifEmpty { "-" }) }
                // The answer to the first try was lost; what was changed since is not in it.
                if (r["already"] != null) say(c.getString(R.string.already_begun))
                if (given || draft.text == text) {
                    draft.files = emptyList()
                    type("")
                }
                chosen.keys.filter { it != "mode" }.forEach(chosen::remove)
                val nextMessage = if (given) "" else draft.finish(request)
                if (nextMessage.isNotBlank()) {
                    val key = "say/${p.pc.id}/$id"
                    val old = unsent[key]
                    unsent[key] = joinText(old?.first.orEmpty(), nextMessage) to old?.second.orEmpty()
                }
                done("task/${p.pc.id}/$id")
            } catch (e: LinkError) {
                if (e.code == "busy" && team != null && !over) { takeOver = true; return@attempt }
                // Under this number something else was taken: only as a new one can it go out, and the user has been told to look first.
                if (e.renew || e.code == "request_conflict") { if (given) renewed++ else draft.renew(request, p.link.stamp()) }
                else draft.tried(request)
                throw e
            }
        }
    }

    if (!given && draft.preparing && prior != null) {
        Column(Modifier.fillMaxSize().imePadding().navigationBarsPadding().padding(16.dp), Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.End) {
                Panel { Text(prior.goal); prior.attachments.forEach { Text(File(it).name) } }
                Hint(listOf(prior.profile, prior.folder).filter { it.isNotBlank() }.joinToString(" · "))
                if (warning != null) Hint(warning)
                Hint(stringResource(if (busy) R.string.chat_preparing else R.string.send_interrupted))
            }
            if (!busy) {
                MainButton({ start(false) }, enabled = online && p.pc.level == "full" && warning == null) { Text(stringResource(R.string.retry)) }
                androidx.compose.material3.TextButton({
                    draft.files = attachments
                    draft.preparing = false
                }) { Text(stringResource(R.string.send_back)) }
            }
            InputBox(draft.next, { draft.next = it }, stringResource(R.string.chat_next), 1, 120.dp) {}
        }
        return
    }
    // What starts it stays in reach of the thumb, however long the page above is.
    // The box is the first thing left when the keyboard takes the room: the page goes back to its start with it, or the line being written is cut.
    val page = rememberScrollState()
    LaunchedEffect(tight) { if (tight) snapshotFlow { page.maxValue to page.value }.collect { if (!page.isScrollInProgress) page.scrollTo(0) } }
    Column(Modifier.fillMaxSize().imePadding().navigationBarsPadding()) {
    Column(Modifier.weight(1f).verticalScroll(page, enabled = !tight).padding(16.dp, if (tight) 4.dp else 16.dp), Arrangement.spacedBy(12.dp)) {
        if (team != null && !tight) Panel { Text(team.title, style = MaterialTheme.typography.titleMedium); if (team.body.isNotBlank()) Markdown(team.body.take(4000)); Hint(stringResource(R.string.team_private)) }
        if (uid.isNotEmpty() && !tight) Panel {
            if (issue == null) Loading() else {
                Text("${issue.key} ${issue.title}", style = MaterialTheme.typography.titleMedium)
                Hint(stringResource(R.string.issue_goes))
                if (issue.comments > 0) Row(Modifier.fillMaxWidth().toggleable(comments, role = Role.Switch) { comments = it }.heightIn(min = 48.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Text(stringResource(R.string.issue_comments, issue.comments), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium); Switch(comments, null) }
                if (issue.files.isNotEmpty()) { Hint(stringResource(R.string.issue_files)); FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { for (f in issue.files) FilterChip(f.id in attach, { attach = if (f.id in attach) attach - f.id else attach + f.id }, { Text(f.label) }) } }
            }
        }
        // Where, what, by whom, then what rarely changes: names and choices are those of the computer.
        if (!tight) Group {
            val none = stringResource(R.string.new_folder_none)
            PickRow(stringResource(R.string.new_folder), folderNow?.name ?: previous?.let { folder.takeIf(String::isNotEmpty) } ?: none, listOf(Choice("", none)) + snap.folders.map { Choice(it.path, it.name, it.path) }, folder, R.drawable.ic_folder, paths = true) { folder = it }
            // A removed destination must be replaced explicitly, even with one PC left.
            if (pcs.size > 1 || missingPc) {
                Line()
                val label = if (missingPc) stringResource(R.string.pc_gone)
                    else if (online) p.pc.name else "${p.pc.name} (${stringResource(R.string.conn_offline)})"
                PickRow(stringResource(R.string.new_pc), label, pcs.map { Choice(it.pc.id, it.pc.name) }, pcId, R.drawable.ic_pc) { pcId = it }
            }
        }
        val hint = stringResource(if (!given) R.string.new_goal else if (team == null) R.string.issue_note else R.string.new_more)
        InputBox(text, ::type, hint, if (tight) 1 else if (given) 3 else 5, if (tight) 88.dp else 380.dp) {
            FileChips(draft.files) { draft.files -= it }
            Row(verticalAlignment = Alignment.CenterVertically) { AttachButton { uris -> scope.attempt(c) { draft.files += takeIn(c, uris) } }; MicButton { type(joinText(text, it)) } }
        }
        if (draft.files.isNotEmpty()) Hint(stringResource(R.string.attach_sub))
        if (prior != null) InputBox(draft.next, { draft.next = it }, stringResource(R.string.chat_next), 1, 120.dp) {}
        Group {
            PickRow(stringResource(R.string.new_ai), profileNow?.label ?: previous?.let { profile.takeIf(String::isNotEmpty) } ?: stringResource(R.string.new_ai_default), snap.profiles.filter { it.ready }.map { Choice(it.id, it.label) }, profileNow?.id, R.drawable.ic_ai) { profile = it }
            val mode = modes.find { it.id == (chosen["mode"] ?: "") }
            if (modes.isNotEmpty()) { Line(); PickRow(snap.options.first { it.id == "mode" }.label, mode?.label.orEmpty(), modes, chosen["mode"].orEmpty(), R.drawable.ic_mode) { if (it != (chosen["mode"] ?: "")) chosen.remove("qa"); chosen["mode"] = it } }
        }
        // What holds is seen without opening it: a choice, else what the way of working brings, else the project.
        fun qaLabel(o: NewOption): String {
            val id = chosen["qa"].orEmpty().ifEmpty { when (chosen["mode"]) { "careful" -> "always"; "quick" -> "risk"; else -> "" } }
            return o.choices.find { it.id == id && id.isNotEmpty() }?.label ?: folderNow?.qa?.ifEmpty { null } ?: o.choices.firstOrNull()?.label.orEmpty()
        }
        val qaNow = if (chosen["mode"] == "chat") "" else snap.options.find { it.id == "qa" }?.let { "${it.label}: ${qaLabel(it)}" }.orEmpty()
        var more by rememberSaveable { mutableStateOf(false) }
        if (snap.options.isNotEmpty()) Group {
            ValueRow(stringResource(R.string.new_options), qaNow, R.drawable.ic_sliders, Role.Button, more) { more = !more }
            if (more) Hint(stringResource(R.string.new_policy), Modifier.padding(14.dp, 0.dp, 14.dp, 8.dp))
            if (more)
            for (o in snap.options) {
                // A separate worktree needs a folder that has one.
                if (o.id == "worktree" && folderNow == null || o.id == "mode") continue
                // A plain chat has no report to check.
                if (chosen["mode"] == "chat" && (o.id == "qa" || o.id == "confirmResult")) continue
                val now = chosen[o.id] ?: o.value
                Line()
                if (o.choices.isEmpty()) Row(Modifier.fillMaxWidth().toggleable(now == "true", role = Role.Switch) { chosen[o.id] = it.toString() }.heightIn(min = 52.dp).padding(horizontal = 14.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Text(o.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium); Switch(now == "true", null) }
                else PickRow(o.label, if (o.id == "qa") qaLabel(o) else o.choices.find { it.id == now }?.label.orEmpty(), o.choices) { chosen[o.id] = it }
            }
        }
    }
    if (!tight) Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(4.dp)) {
        if (!online) Hint(stringResource(R.string.needs_connection)) else if (p.pc.level != "full") Hint(stringResource(R.string.err_level)) else if (!given && text.isBlank()) Hint(stringResource(R.string.new_first))
        if (warning != null) Hint(warning)
        MainButton({ start(false) }, Modifier.fillMaxWidth().heightIn(min = 52.dp), enabled = warning == null && online && !busy && p.pc.level == "full" && (text.isNotBlank() || team != null || issue?.title?.isNotEmpty() == true)) { if (!busy) Icon(Icons.Default.PlayArrow, null, Modifier.size(20.dp)); Text(stringResource(if (busy) R.string.sending else R.string.start), Modifier.padding(start = 6.dp), style = MaterialTheme.typography.titleSmall) }
    }
    }
    if (takeOver) Confirm(stringResource(R.string.err_busy), stringResource(R.string.takeover_sub), stringResource(R.string.takeover), onNo = { takeOver = false }) { start(true) }
}

/** Where something longer is written, here and under a task: one frame with what belongs to it. It grows with the text up to `max` and scrolls inside from there on. */
@Composable
fun InputBox(text: String, type: (String) -> Unit, hint: String, lines: Int, max: Dp, modifier: Modifier = Modifier, below: @Composable () -> Unit) {
    var on by remember { mutableStateOf(false) }
    Surface(modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surfaceContainer, border = BorderStroke(1.dp, if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant)) {
        Column {
            TextField(text, type, Modifier.fillMaxWidth().heightIn(max = max).onFocusChanged { on = it.isFocused }, placeholder = { Text(hint) }, minLines = lines, colors = bare(), textStyle = MaterialTheme.typography.bodyLarge)
            Column(Modifier.padding(4.dp, 0.dp, 8.dp, 4.dp)) { below() }
        }
    }
}

/** A field without a frame of its own. */
@Composable
fun bare() = TextFieldDefaults.colors(
    focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent, disabledContainerColor = Color.Transparent,
    focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, disabledIndicatorColor = Color.Transparent,
)

@Composable
fun Field(label: Int, content: @Composable () -> Unit) = Column { Hint(stringResource(label)); content() }
