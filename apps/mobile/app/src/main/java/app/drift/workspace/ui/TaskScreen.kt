package app.drift.workspace.ui

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.drift.workspace.PcView
import app.drift.workspace.R
import app.drift.workspace.link.ActionView
import app.drift.workspace.link.Block
import app.drift.workspace.link.Changes
import app.drift.workspace.link.Conn
import app.drift.workspace.link.Diff
import app.drift.workspace.link.Step
import app.drift.workspace.link.TaskDetail
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import java.io.File

private fun minutes(ms: Long): String = (ms / 60_000).let { if (it >= 60) "${it / 60}:${(it % 60).toString().padStart(2, '0')}h" else "${it}m" }

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TaskScreen(p: PcView, id: String, open: (String) -> Unit) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var x by remember(p.pc.id, id) { mutableStateOf<TaskDetail?>(null) }
    var failed by remember(p.pc.id, id) { mutableStateOf<Throwable?>(null) }
    var tries by remember { mutableIntStateOf(0) }
    val snap = p.state.snapshot
    val root = x?.rootId ?: id
    // Loaded again whenever the computer says that this task or its decisions changed.
    val mark = snap.rows.find { it.id == root } to snap.decisions.filter { it.rootId == root }.map { it.id }
    LaunchedEffect(p.pc.id, id, mark, p.state.conn, tries) {
        if (p.state.conn == Conn.Online) try { x = p.link.task(id); failed = null } catch (e: java.io.IOException) { failed = e }
    }
    val d = x
    if (d == null) {
        val row = snap.rows.find { it.id == id }
        return Column(Modifier.fillMaxSize().padding(16.dp), Arrangement.spacedBy(10.dp)) {
            StaleNote(p)
            if (row != null) { Text(row.title, style = MaterialTheme.typography.titleLarge); PillView(row.status); if (row.note.isNotEmpty()) Text(row.note) }
            when {
                failed != null -> { Text(stringResource(errorText(failed!!))); FilledTonalButton({ tries++ }) { Text(stringResource(R.string.retry)) } }
                p.state.conn == Conn.Online || p.state.conn == Conn.Connecting -> Loading()
                else -> Hint(stringResource(R.string.needs_connection))
            }
        }
    }
    val online = p.state.conn == Conn.Online
    val full = online && p.pc.level == "full"
    var busy by remember { mutableStateOf(false) }
    var ask by remember { mutableStateOf<ActionView?>(null) }
    var sharing by remember { mutableStateOf<Block?>(null) }
    fun run(cmd: String, vararg args: Pair<String, JsonElement>, after: (kotlinx.serialization.json.JsonObject) -> Unit = {}) {
        busy = true
        scope.attempt(c, { busy = false }) { after(p.link.command(cmd, mapOf("id" to JsonPrimitive(id), *args))); tries++ }
    }
    fun act(a: ActionView) = if (a.id == "pause") run("pause") else run("act", "action" to JsonPrimitive(a.id))

    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            item("head") {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    StaleNote(p)
                    d.parent?.let { TextButton({ open("task/${p.pc.id}/${it.id}") }, contentPadding = PaddingValues(0.dp)) { Text("↑ ${it.title}", maxLines = 1, overflow = TextOverflow.Ellipsis) } }
                    Text(d.title, style = MaterialTheme.typography.titleLarge)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        PillView(d.status)
                        val worked = d.workedMs + if (online && d.workingSince > 0) System.currentTimeMillis() - d.workingSince else 0
                        Hint(listOf(d.who, d.session, if (worked >= 60_000) minutes(worked) else "").filter { it.isNotEmpty() }.joinToString(" · "))
                    }
                    if (d.need.isNotEmpty()) Text(d.need, color = toneColor("need"), style = MaterialTheme.typography.bodyMedium)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (a in d.actions) {
                            val may = !busy && online && (p.pc.level == "full" || (p.pc.level == "answer" && a.id == "pause"))
                            val go = { if (a.confirm.isEmpty()) act(a) else ask = a }
                            if (a.tone == "primary") Button(go, enabled = may) { Text(a.label) } else OutlinedButton(go, enabled = may) { Text(a.label, color = if (a.tone == "danger" && may) MaterialTheme.colorScheme.error else Color.Unspecified) }
                        }
                        if (d.handoff.isNotEmpty()) Picker(stringResource(R.string.handoff), d.handoff.map { it.id to it.label }, enabled = full && !busy) { run("handoff", "profileId" to JsonPrimitive(it)) }
                    }
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (d.log) FilledTonalButton({ open("log/${p.pc.id}/$id") }) { Text(stringResource(R.string.conversation)) }
                        if (d.git) FilledTonalButton({ open("changes/${p.pc.id}/$id") }) { Text(stringResource(R.string.changes)) }
                        if (d.preview) FilledTonalButton({ open("preview/${p.pc.id}/$root") }, enabled = full) { Text(stringResource(R.string.preview)) }
                        // An older computer sends no options and has no notes for phones either.
                        snap.rows.find { it.id == root }?.folder?.takeIf { it.isNotEmpty() && snap.options.isNotEmpty() }?.let { f -> FilledTonalButton({ open("notes/${p.pc.id}/${Uri.encode(f)}") }) { Text(stringResource(R.string.notes)) } }
                    }
                }
            }
            items(d.decisions, { "d-${it.id}" }) { DecisionCard(p, it, openTask = null) }
            items(d.sections, { "s-${it.id}" }) { s ->
                Panel {
                    Fold(s.title, s.open, "$id-${s.id}") {
                        Blocks(s.blocks, p.link, scope, { open("task/${p.pc.id}/$it") }, { b -> run("propose", "proposalId" to JsonPrimitive(b.id)) { r -> (r["id"] as? JsonPrimitive)?.content?.let { open("task/${p.pc.id}/$it") } } }, { sharing = it }, if (full) "full" else "view")
                    }
                }
            }
        }
        if (d.say.isNotEmpty() && p.pc.level == "full") SayBar("$id-say", d.say, online) { text, files -> p.link.command("instruct", mapOf("id" to JsonPrimitive(id), "text" to JsonPrimitive(text), "files" to p.link.uploadAll(files))); tries++ }
    }
    ask?.let { a -> Confirm(a.label, a.confirm, a.label, a.tone == "danger", { ask = null }) { act(a) } }
    sharing?.let { b -> ShareDialog(b, { sharing = null }) { text, files -> run("share", "text" to JsonPrimitive(text), "files" to JsonArray(files.map(::JsonPrimitive))) } }
}

/** Exactly this goes to the team; the user reads and may change it first. */
@Composable
private fun ShareDialog(b: Block, close: () -> Unit, send: (String, List<String>) -> Unit) {
    var text by rememberSaveable { mutableStateOf(b.text) }
    var files by remember { mutableStateOf(emptySet<String>()) }
    AlertDialog(close, title = { Text(stringResource(R.string.share_title, b.channel)) }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Hint(stringResource(R.string.share_sub))
            OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth().weight(1f, false), textStyle = MaterialTheme.typography.bodySmall)
            for (f in b.files) Row(Modifier.fillMaxWidth().clickable { files = if (f in files) files - f else files + f }, verticalAlignment = Alignment.CenterVertically) { Checkbox(f in files, null, Modifier.padding(8.dp)); Text(f.substringAfterLast('/').substringAfterLast('\\'), style = MaterialTheme.typography.bodySmall) }
        }
    }, confirmButton = { TextButton({ close(); send(text, files.toList()) }, enabled = text.isNotBlank()) { Text(stringResource(R.string.send)) } }, dismissButton = { TextButton(close) { Text(stringResource(R.string.cancel)) } })
}

@Composable
fun Picker(label: String, items: List<Pair<String, String>>, enabled: Boolean = true, modifier: Modifier = Modifier, pick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        OutlinedButton({ open = true }, enabled = enabled) { Text("$label ▾", maxLines = 1, overflow = TextOverflow.Ellipsis) }
        DropdownMenu(open, { open = false }) { for ((id, text) in items) DropdownMenuItem({ Column { Text(text.substringBefore('\n')); if ('\n' in text) Text(text.substringAfter('\n'), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.StartEllipsis) } }, { open = false; pick(id) }) }
    }
}

/** The text stays until it has arrived. */
@Composable
fun SayBar(key: String, hint: String, online: Boolean, attach: Boolean = true, send: suspend (String, List<File>) -> Unit) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by rememberSaveable(key) { mutableStateOf("") }
    var files by remember(key) { mutableStateOf(emptyList<File>()) }
    var busy by remember { mutableStateOf(false) }
    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh) {
        Column(Modifier.fillMaxWidth().imePadding().navigationBarsPadding().padding(8.dp)) {
            FileChips(files) { files = files - it }
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (attach) AttachButton { uris: List<Uri> -> scope.attempt(c) { files = files + takeIn(c, uris) } }
                OutlinedTextField(text, { text = it }, Modifier.weight(1f), placeholder = { Text(if (online) hint else stringResource(R.string.needs_connection), maxLines = 1, overflow = TextOverflow.Ellipsis) }, trailingIcon = { MicButton { text = joinText(text, it) } }, maxLines = 5)
                IconButton({ busy = true; scope.attempt(c, { busy = false }) { send(text.trim(), files); text = ""; files = emptyList() } }, enabled = online && !busy && (text.isNotBlank() || files.isNotEmpty())) { Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.send)) }
            }
        }
    }
}

@Composable
fun LogScreen(p: PcView, id: String) {
    var steps by remember(id) { mutableStateOf<List<Step>?>(null) }
    var failed by remember { mutableStateOf<Throwable?>(null) }
    val list = rememberLazyListState()
    // The conversation grows between the task's own events; while it is on screen it is read along.
    LaunchedEffect(p.pc.id, id, p.state.conn) {
        while (p.state.conn == Conn.Online) {
            try {
                val next = p.link.log(id)
                val atEnd = steps == null || !list.canScrollForward
                if (next != steps) { steps = next; if (atEnd && next.isNotEmpty()) list.scrollToItem(next.size) }
                failed = null
            } catch (e: java.io.IOException) { failed = e }
            delay(4000)
        }
    }
    LazyColumn(Modifier.fillMaxSize(), list, contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 32.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { StaleNote(p); if (steps == null) failed?.let { Text(stringResource(errorText(it))) } ?: Loading() else if (steps!!.isEmpty()) Hint(stringResource(R.string.no_log)) }
        itemsIndexed(steps.orEmpty()) { i, s ->
            when (s.kind) {
                "tool" -> Text(s.text, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis)
                "user" -> Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = MaterialTheme.shapes.medium) {
                    // The briefing Drift writes is long; its beginning tells which one it is.
                    var all by rememberSaveable("$id-$i") { mutableStateOf(false) }
                    Text(s.text, Modifier.fillMaxWidth().clickable { all = !all }.padding(12.dp), style = MaterialTheme.typography.bodyMedium, maxLines = if (all) Int.MAX_VALUE else 5, overflow = TextOverflow.Ellipsis)
                }
                else -> Markdown(s.text)
            }
        }
        item { Box(Modifier.width(1.dp)) }
    }
}

@Composable
fun ChangesScreen(p: PcView, id: String) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var changes by remember(id) { mutableStateOf<Changes?>(null) }
    var failed by remember { mutableStateOf<Throwable?>(null) }
    var file by rememberSaveable(id) { mutableStateOf("") }
    var diff by remember { mutableStateOf<Diff?>(null) }
    LaunchedEffect(p.pc.id, id, p.state.conn) { if (p.state.conn == Conn.Online) try { changes = p.link.changes(id) } catch (e: java.io.IOException) { failed = e } }
    LaunchedEffect(file, p.state.conn) { diff = null; if (file.isNotEmpty() && p.state.conn == Conn.Online) scope.attempt(c) { diff = p.link.diff(id, file) } }
    val x = changes
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 32.dp)) {
        item { StaleNote(p); if (x == null) failed?.let { Text(stringResource(errorText(it))) } ?: Loading() else if (!x.repo) Hint(stringResource(R.string.no_git)) else { Hint(stringResource(R.string.changes_sub, x.branch)); if (x.files.isEmpty()) Hint(stringResource(R.string.no_changes)) } }
        items(x?.files.orEmpty(), { it.path }) { f ->
            Column {
                Row(Modifier.fillMaxWidth().clickable { file = if (file == f.path) "" else f.path }.padding(vertical = 11.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    Text(f.status, color = toneColor(if (f.status == "D") "bad" else if (f.status in "UA") "ok" else "need"), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                    Text(f.path, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.StartEllipsis)
                    if (f.add > 0) Text("+${f.add}", color = toneColor("ok"), style = MaterialTheme.typography.labelMedium)
                    if (f.del > 0) Text("−${f.del}", color = toneColor("bad"), style = MaterialTheme.typography.labelMedium)
                }
                if (file == f.path) diff?.let { DiffView(it) } ?: Loading()
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
    }
}

@Composable
private fun DiffView(d: Diff) {
    val lines = remember(d) { d.diff.lines().dropWhile { !it.startsWith("@@") }.filter { !it.startsWith("diff --git ") && !it.startsWith("index ") && !it.startsWith("--- ") && !it.startsWith("+++ ") } }
    if (lines.isEmpty()) return Hint(stringResource(R.string.no_text_diff), Modifier.padding(bottom = 10.dp))
    Column(Modifier.fillMaxWidth().padding(bottom = 10.dp).horizontalScroll(rememberScrollState())) {
        for (l in lines.take(1500)) {
            val tone = when { l.startsWith("+") -> toneColor("ok"); l.startsWith("-") -> toneColor("bad"); else -> null }
            Text(l.ifEmpty { " " }, Modifier.background(tone?.copy(alpha = 0.12f) ?: Color.Transparent).padding(horizontal = 6.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = if (l.startsWith("@@")) MaterialTheme.colorScheme.primary else Color.Unspecified, softWrap = false)
        }
        if (d.truncated || lines.size > 1500) Hint(stringResource(R.string.diff_cut))
    }
}
