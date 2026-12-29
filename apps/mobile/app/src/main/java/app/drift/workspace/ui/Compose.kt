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
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.clickable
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
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import app.drift.workspace.link.Choice
import app.drift.workspace.link.Conn
import app.drift.workspace.link.LinkError
import app.drift.workspace.team.TeamTask
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File

/** A new task, kept while the user looks something up elsewhere. Text and files of other apps land here, too. */
class Draft { var text by mutableStateOf(""); var files by mutableStateOf(emptyList<File>()) }

private val CHOSEN = listSaver<SnapshotStateMap<String, String>, String>({ m -> m.flatMap { listOf(it.key, it.value) } }, { l -> mutableStateMapOf(*l.chunked(2).map { it[0] to it[1] }.toTypedArray()) })

@OptIn(ExperimentalLayoutApi::class)
/** `space` and `team`: a task of the team that one of the own AIs is to take. `uid`: an issue of another service instead, known to the only computer in `pcs`. */
@Composable
fun NewTask(app: DriftApp, pcs: List<PcView>, draft: Draft, space: String, team: TeamTask?, done: (String) -> Unit, open: (String) -> Unit, uid: String = "") {
    if (pcs.isEmpty()) return NoPc(open)
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    // In a project a new task is for that project.
    val last = remember { app.saved.value.settings.let { if (it.projectDir.isEmpty()) it else it.copy(lastPc = it.projectPc, lastFolder = it.projectDir) } }
    var pcId by rememberSaveable { mutableStateOf(pcs.find { it.pc.id == last.lastPc && it.state.conn == Conn.Online }?.pc?.id ?: pcs.firstOrNull { it.state.conn == Conn.Online }?.pc?.id ?: pcs.first().pc.id) }
    val p = pcs.find { it.pc.id == pcId } ?: pcs.first()
    val snap = p.state.snapshot
    val issue = if (uid.isEmpty()) null else rememberIssue(p, uid).x
    var comments by rememberSaveable { mutableStateOf(true) }
    var attach by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var folder by rememberSaveable(pcId, issue?.dir) { mutableStateOf(issue?.dir?.ifEmpty { null } ?: last.lastFolder) }
    var profile by rememberSaveable(pcId) { mutableStateOf(last.lastProfile) }
    val folderNow = snap.folders.find { it.path == folder }
    val profileNow = snap.profiles.find { it.id == profile && it.ready } ?: snap.profiles.find { it.id == snap.defaultProfile && it.ready } ?: snap.profiles.find { it.ready }
    val modes = snap.options.find { it.id == "mode" }?.choices.orEmpty()
    // The way of working stays as it was chosen last.
    val chosen = rememberSaveable(pcId, saver = CHOSEN) { mutableStateMapOf<String, String>().also { m -> last.lastMode.ifEmpty { "chat" }.let { k -> if (modes.any { it.id == k }) m["mode"] = k } } }
    var words by rememberSaveable { mutableStateOf("") }
    val given = team != null || uid.isNotEmpty()
    val text = if (!given) draft.text else words
    fun type(s: String) { if (!given) draft.text = s else words = s }
    var busy by remember { mutableStateOf(false) }
    var takeOver by remember { mutableStateOf(false) }
    val online = p.state.conn == Conn.Online

    fun start(over: Boolean) {
        busy = true
        scope.attempt(c, { busy = false }) {
            val args = buildMap<String, JsonElement> {
                put("goal", JsonPrimitive(text.trim()))
                folderNow?.let { put("folder", JsonPrimitive(it.path)) }
                profileNow?.let { put("profileId", JsonPrimitive(it.id)) }
                if (chosen.isNotEmpty()) put("options", JsonObject(chosen.mapValues { JsonPrimitive(it.value) }))
                put("files", p.link.uploadAll(draft.files))
                if (team != null) put("team", JsonObject(mapOf("workspaceId" to JsonPrimitive(space), "taskId" to JsonPrimitive(team.id), "userId" to JsonPrimitive(app.saved.value.team?.user?.id.orEmpty()))))
                if (over) put("takeOver", JsonPrimitive(true))
                if (uid.isNotEmpty()) { put("uid", JsonPrimitive(uid)); put("start", JsonPrimitive(true)); put("comments", JsonPrimitive(comments)); put("attach", JsonArray(attach.map(::JsonPrimitive))) }
            }
            try {
                val r = p.link.command(if (uid.isEmpty()) "create" else "issue", args)
                app.settings { it.copy(lastPc = p.pc.id, lastFolder = folder, lastProfile = profile, lastMode = if (modes.isEmpty()) it.lastMode else chosen["mode"].orEmpty().ifEmpty { "-" }) }
                draft.files = emptyList()
                chosen.keys.filter { it != "mode" }.forEach(chosen::remove)
                type("")
                done("task/${p.pc.id}/${(r["id"] as JsonPrimitive).content}")
            } catch (e: LinkError) {
                if (e.code == "busy" && team != null && !over) takeOver = true else throw e
            }
        }
    }

    // What starts it stays in reach of the thumb, however long the page above is.
    Column(Modifier.fillMaxSize().imePadding().navigationBarsPadding()) {
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(12.dp)) {
        if (team != null) Panel { Text(team.title, style = MaterialTheme.typography.titleMedium); if (team.body.isNotBlank()) Markdown(team.body.take(4000)); Hint(stringResource(R.string.team_private)) }
        if (uid.isNotEmpty()) Panel {
            if (issue == null) Loading() else {
                Text("${issue.key} ${issue.title}", style = MaterialTheme.typography.titleMedium)
                Hint(stringResource(R.string.issue_goes))
                if (issue.comments > 0) Row(Modifier.fillMaxWidth().toggleable(comments, role = Role.Switch) { comments = it }.heightIn(min = 48.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Text(stringResource(R.string.issue_comments, issue.comments), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium); Switch(comments, null) }
                if (issue.files.isNotEmpty()) { Hint(stringResource(R.string.issue_files)); FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { for (f in issue.files) FilterChip(f.id in attach, { attach = if (f.id in attach) attach - f.id else attach + f.id }, { Text(f.label) }) } }
            }
        }
        OutlinedTextField(text, ::type, Modifier.fillMaxWidth().heightIn(min = if (!given) 160.dp else 90.dp), label = { Text(stringResource(if (!given) R.string.new_goal else if (team == null) R.string.issue_note else R.string.new_more)) }, trailingIcon = { MicButton { type(joinText(text, it)) } })
        FileChips(draft.files) { draft.files -= it }
        Row(verticalAlignment = Alignment.CenterVertically) { AttachButton { uris -> scope.attempt(c) { draft.files += takeIn(c, uris) } }; Hint(stringResource(R.string.attach_sub)) }
        // Text, AI, way of working, project, then what rarely changes: the same order and names as on the computer.
        Column {
            PickRow(stringResource(R.string.new_ai), profileNow?.label ?: stringResource(R.string.new_ai_default), items = snap.profiles.filter { it.ready }.map { Choice(it.id, it.label) }) { profile = it }
            val mode = modes.find { it.id == (chosen["mode"] ?: "") }
            if (modes.isNotEmpty()) PickRow(snap.options.first { it.id == "mode" }.label, mode?.label.orEmpty(), mode?.hint.orEmpty(), modes) { if (it != (chosen["mode"] ?: "")) chosen.remove("qa"); chosen["mode"] = it }
            val none = stringResource(R.string.new_folder_none)
            PickRow(stringResource(R.string.new_folder), folderNow?.name ?: none, items = listOf(Choice("", none)) + snap.folders.map { Choice(it.path, it.name, it.path) }, paths = true) { folder = it }
            // With one computer there is nothing to choose.
            if (pcs.size > 1) PickRow(stringResource(R.string.new_pc), "${p.pc.name}${if (online) "" else " (${stringResource(R.string.conn_offline)})"}", items = pcs.map { Choice(it.pc.id, it.pc.name) }) { pcId = it }
        }
        // What holds is seen without opening it: a choice, else what the way of working brings, else the project.
        fun qaLabel(o: NewOption): String {
            val id = chosen["qa"].orEmpty().ifEmpty { when (chosen["mode"]) { "careful" -> "always"; "quick" -> "risk"; else -> "" } }
            return o.choices.find { it.id == id && id.isNotEmpty() }?.label ?: folderNow?.qa?.ifEmpty { null } ?: o.choices.firstOrNull()?.label.orEmpty()
        }
        val qaNow = if (chosen["mode"] == "chat") "" else snap.options.find { it.id == "qa" }?.let { "${it.label}: ${qaLabel(it)}" }.orEmpty()
        if (snap.options.isNotEmpty()) Fold(listOf(stringResource(R.string.new_options), qaNow).filter { it.isNotEmpty() }.joinToString(" · "), false, "options") {
            Hint(stringResource(R.string.new_policy))
            for (o in snap.options) {
                // A separate worktree needs a folder that has one.
                if (o.id == "worktree" && folderNow == null || o.id == "mode") continue
                // A plain chat has no report to check.
                if (chosen["mode"] == "chat" && (o.id == "qa" || o.id == "confirmResult")) continue
                val now = chosen[o.id] ?: o.value
                if (o.choices.isEmpty()) Row(Modifier.fillMaxWidth().toggleable(now == "true", role = Role.Switch) { chosen[o.id] = it.toString() }.heightIn(min = 48.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Text(o.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium); Switch(now == "true", null) }
                else PickRow(o.label, if (o.id == "qa") qaLabel(o) else o.choices.find { it.id == now }?.label.orEmpty(), items = o.choices) { chosen[o.id] = it }
            }
        }
    }
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(4.dp)) {
        if (!online) Hint(stringResource(R.string.needs_connection)) else if (p.pc.level != "full") Hint(stringResource(R.string.err_level))
        Button({ start(false) }, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = online && !busy && p.pc.level == "full" && (text.isNotBlank() || team != null || issue?.title?.isNotEmpty() == true)) { Text(stringResource(if (busy) R.string.sending else R.string.start)) }
    }
    }
    if (takeOver) Confirm(stringResource(R.string.err_busy), stringResource(R.string.takeover_sub), stringResource(R.string.takeover), onNo = { takeOver = false }) { start(true) }
}

/** One choice as a line of its own: what it is about, what holds now, and all of it to tap. */
@Composable
fun PickRow(title: String, now: String, hint: String = "", items: List<Choice>, paths: Boolean = false, pick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.fillMaxWidth().clickable(role = Role.DropdownList) { open = true }.heightIn(min = 56.dp).padding(vertical = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Hint(title)
                Text(now, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (hint.isNotEmpty()) Hint(hint)
            }
            Icon(Icons.Default.KeyboardArrowDown, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        DropdownMenu(open, { open = false }) {
            for (x in items) DropdownMenuItem({
                Column(Modifier.padding(vertical = 6.dp)) {
                    Text(x.label, fontWeight = if (x.label == now) FontWeight.SemiBold else null)
                    if (x.hint.isNotEmpty()) Text(x.hint, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, maxLines = if (paths) 1 else 3, overflow = if (paths) TextOverflow.StartEllipsis else TextOverflow.Ellipsis)
                }
            }, { open = false; pick(x.id) })
        }
    }
    HorizontalDivider()
}

@Composable
fun Field(label: Int, content: @Composable () -> Unit) = Column { Hint(stringResource(label)); content() }
