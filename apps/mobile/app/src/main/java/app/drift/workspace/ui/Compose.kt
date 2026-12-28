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
import androidx.compose.material3.Button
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

    Column(Modifier.fillMaxSize().imePadding().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(12.dp)) {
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
        if (pcs.size == 1) { Field(R.string.new_pc) { Text(p.pc.name) } } else Field(R.string.new_pc) { Picker("${p.pc.name}${if (online) "" else " (${stringResource(R.string.conn_offline)})"}", pcs.map { it.pc.id to it.pc.name }) { pcId = it } }
        Field(R.string.new_folder) {
            val none = stringResource(R.string.new_folder_none)
            Picker(folderNow?.name ?: none, listOf("" to none) + snap.folders.map { it.path to "${it.name}\n${it.path}" }) { folder = it }
        }
        Field(R.string.new_ai) { Picker(profileNow?.label ?: stringResource(R.string.new_ai_default), snap.profiles.filter { it.ready }.map { it.id to it.label }) { profile = it } }
        if (modes.isNotEmpty()) Column {
            Hint(snap.options.first { it.id == "mode" }.label)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { for (m in modes) FilterChip((chosen["mode"] ?: "") == m.id, { chosen["mode"] = m.id }, { Text(m.label) }) }
        }
        if (snap.options.isNotEmpty()) Fold(stringResource(R.string.new_options), false, "options") {
            for (o in snap.options) {
                // A separate worktree needs a folder that has one.
                if (o.id == "worktree" && folderNow == null || o.id == "mode") continue
                val now = chosen[o.id] ?: o.value
                if (o.choices.isEmpty()) Row(Modifier.fillMaxWidth().toggleable(now == "true", role = Role.Switch) { chosen[o.id] = it.toString() }.heightIn(min = 48.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Text(o.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium); Switch(now == "true", null) }
                else Column { Hint(o.label); Picker(o.choices.find { it.id == now }?.label.orEmpty(), o.choices.map { it.id to it.label }) { chosen[o.id] = it } }
            }
        }
        Hint(stringResource(R.string.new_policy))
        Button({ start(false) }, Modifier.fillMaxWidth(), enabled = online && !busy && p.pc.level == "full" && (text.isNotBlank() || team != null || issue?.title?.isNotEmpty() == true)) { Text(stringResource(if (busy) R.string.sending else R.string.start)) }
        if (!online) Hint(stringResource(R.string.needs_connection)) else if (p.pc.level != "full") Hint(stringResource(R.string.err_level))
    }
    if (takeOver) Confirm(stringResource(R.string.err_busy), stringResource(R.string.takeover_sub), stringResource(R.string.takeover), onNo = { takeOver = false }) { start(true) }
}

@Composable
fun Field(label: Int, content: @Composable () -> Unit) = Column { Hint(stringResource(label)); content() }
