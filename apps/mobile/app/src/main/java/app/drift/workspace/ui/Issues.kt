package app.drift.workspace.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.drift.workspace.PcView
import app.drift.workspace.R
import app.drift.workspace.link.Conn
import app.drift.workspace.link.IssueDetail
import app.drift.workspace.link.IssueRow
import app.drift.workspace.link.IssueRows
import app.drift.workspace.link.ReportDraft
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonPrimitive

/** Work of the services connected on the computer. The computer signs in there; this phone holds no account of them. */

/** The latest look at an issue, by place. */
internal val seenIssues = object : LinkedHashMap<String, IssueDetail>(16, 0.75f, true) { override fun removeEldestEntry(e: Map.Entry<String, IssueDetail>) = size > 12 }

fun openWeb(c: Context, url: String) {
    if (!Regex("^https?://.*", RegexOption.IGNORE_CASE).matches(url)) return
    runCatching { c.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }.onFailure { say(c.getString(R.string.err_no_app)) }
}

@Composable
fun IssuesPage(p: PcView, project: String, withPc: Boolean, open: (String) -> Unit) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    // A project shows its own issues first, when one is linked to it.
    var here by rememberSaveable(p.pc.id, project) { mutableStateOf(project.isNotEmpty()) }
    var closed by rememberSaveable { mutableStateOf(false) }
    var words by rememberSaveable { mutableStateOf("") }
    var rows by remember(p.pc.id, project) { mutableStateOf<IssueRows?>(null) }
    var failed by remember(p.pc.id, project) { mutableStateOf<Throwable?>(null) }
    var busy by remember { mutableStateOf(false) }
    var asked by remember { mutableStateOf("") }
    // Taking one over makes a task: the list then says so.
    val tasks = p.state.snapshot.rows.size
    LaunchedEffect(p.state.conn, project, here, closed, words, tasks) {
        if (p.state.conn != Conn.Online) return@LaunchedEffect
        // Each search is a request to the service: it waits until the typing stops.
        if (words != asked) delay(600)
        asked = words
        try {
            val r = p.link.issues(if (here) project else "", project, !closed, words.trim())
            if (here && !r.linked) here = false
            rows = r; failed = null
        } catch (e: java.io.IOException) { failed = e }
    }
    fun more(fresh: Boolean) {
        busy = true
        scope.attempt(c, { busy = false }) {
            val now = rows
            val r = p.link.issues(if (here) project else "", project, !closed, words.trim(), if (fresh) "" else now?.more.orEmpty(), fresh)
            rows = if (fresh || now == null) r else r.copy(items = (now.items + r.items).distinctBy { it.uid })
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (withPc) Text(p.pc.name, style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (project.isNotEmpty() && rows?.linked == true) FilterChip(here, { here = !here }, { Text(stringResource(R.string.issues_here)) })
            FilterChip(closed, { closed = !closed }, { Text(stringResource(R.string.issues_closed)) })
            Row(Modifier.weight(1f), Arrangement.End) { IconButton({ more(true) }, enabled = !busy && p.state.conn == Conn.Online) { Icon(Icons.Default.Refresh, stringResource(R.string.refresh)) } }
        }
        OutlinedTextField(words, { words = it.take(200) }, Modifier.fillMaxWidth(), placeholder = { Text(stringResource(R.string.issues_find)) }, singleLine = true, leadingIcon = { Icon(Icons.Default.Search, null) })
        val r = rows
        if (r == null) { if (p.state.conn == Conn.Online) failed?.let { Text(stringResource(errorText(it))) } ?: Loading() else Hint(stringResource(R.string.needs_connection)) }
        else {
            for (x in r.problems) Text(x, color = toneColor("need"), style = MaterialTheme.typography.bodySmall)
            if (r.items.isEmpty() && r.problems.isEmpty()) Hint(stringResource(R.string.issues_none), Modifier.padding(vertical = 16.dp))
            for (x in r.items) IssueCard(x) { open("issue/${p.pc.id}/${Uri.encode(x.uid)}") }
            if (r.more.isNotEmpty()) TextButton({ more(false) }, enabled = !busy) { Text(stringResource(R.string.issues_more)) }
        }
    }
}

@Composable
private fun IssueCard(x: IssueRow, open: () -> Unit) = Surface(open, Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainer) {
    Column(Modifier.padding(14.dp), Arrangement.spacedBy(5.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
            Text("${x.key} ${x.title}", Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (x.pill.text.isNotEmpty()) PillView(x.pill)
        }
        Hint(x.sub, lines = 2)
        if (x.task.isNotEmpty()) Text(stringResource(R.string.issue_has_task, x.task), style = MaterialTheme.typography.bodySmall, color = toneColor("ok"))
    }
}

/** What an issue says. Looking costs nothing and starts nothing. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun IssueScreen(p: PcView, uid: String, open: (String) -> Unit) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val (x, failed, again) = rememberIssue(p, uid)
    var busy by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(16.dp, 4.dp, 16.dp, 24.dp), Arrangement.spacedBy(12.dp)) {
        StaleNote(p)
        if (x == null) { if (failed != null) Text(stringResource(errorText(failed))) else if (p.state.conn == Conn.Online) Loading() else Hint(stringResource(R.string.needs_connection)); return@Column }
        if (x.problem.isNotEmpty()) Text(x.problem, color = toneColor("need"))
        if (x.title.isNotEmpty()) Text(x.title, style = MaterialTheme.typography.titleLarge)
        val may = p.state.conn == Conn.Online && p.pc.level == "full" && !busy
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (x.task.isNotEmpty()) Button({ open("task/${p.pc.id}/${x.task}") }) { Text(stringResource(R.string.issue_open_task, x.task)) }
            else if (x.problem.isEmpty()) {
                Button({ open("newissue/${p.pc.id}/${Uri.encode(uid)}") }, enabled = may) { Text(stringResource(R.string.issue_to_ai)) }
                FilledTonalButton({
                    busy = true
                    scope.attempt(c, { busy = false }) {
                        val r = p.link.command("issue", mapOf("uid" to JsonPrimitive(uid), "folder" to JsonPrimitive(x.dir), "start" to JsonPrimitive(false)))
                        say(c.getString(R.string.issue_imported, r["id"]?.jsonPrimitive?.contentOrNull.orEmpty()))
                        again()
                    }
                }, enabled = may) { Text(stringResource(R.string.issue_import)) }
            }
            if (x.url.isNotEmpty()) TextButton({ openWeb(c, x.url) }) { Text(stringResource(R.string.issue_original)) }
            TextButton(again, enabled = p.state.conn == Conn.Online) { Text(stringResource(R.string.refresh)) }
        }
        if (x.task.isEmpty() && x.problem.isEmpty()) Hint(stringResource(if (p.pc.level == "full") R.string.issue_free else R.string.err_level))
        for (s in x.sections) Panel { Fold(s.title, s.open, "issue-$uid-${s.id}") { Blocks(s.blocks, p.link, scope, {}) } }
    }
}

internal data class IssueLook(val x: IssueDetail?, val failed: Throwable?, val again: () -> Unit)

@Composable
internal fun rememberIssue(p: PcView, uid: String): IssueLook {
    val place = "issue/${p.pc.id}/${Uri.encode(uid)}"
    var x by remember(place) { mutableStateOf(seenIssues[place]) }
    var failed by remember(place) { mutableStateOf<Throwable?>(null) }
    var tries by remember(place) { mutableIntStateOf(0) }
    LaunchedEffect(place, p.state.conn, tries) {
        if (p.state.conn == Conn.Online) try { x = p.link.issue(uid, tries > 0).also { seenIssues[place] = it; titles[place] = it.key }; failed = null } catch (e: java.io.IOException) { failed = e }
    }
    return IssueLook(x, failed) { tries++ }
}

/** This goes to the service, with the line that marks it as sent; the user reads and may change it first. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ReportScreen(p: PcView, task: String, done: () -> Unit) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val key = "report/${p.pc.id}/$task"
    var d by remember(key) { mutableStateOf<ReportDraft?>(null) }
    var failed by remember(key) { mutableStateOf<Throwable?>(null) }
    var text by rememberSaveable(key) { mutableStateOf(unsent[key]?.first.orEmpty()) }
    var to by rememberSaveable(key) { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var tries by remember { mutableIntStateOf(0) }
    KeepUnsent(key) { text to emptyList() }
    LaunchedEffect(key, p.state.conn, tries) {
        if (p.state.conn == Conn.Online && d == null) try {
            val r = p.link.report(task)
            if (text.isEmpty()) text = r.text
            if (to == null) to = r.suggest
            d = r; failed = null
        } catch (e: java.io.IOException) { failed = e }
    }
    Column(Modifier.fillMaxSize().imePadding().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(16.dp, 4.dp, 16.dp, 24.dp), Arrangement.spacedBy(12.dp)) {
        StaleNote(p)
        val x = d
        if (x == null) { if (failed != null) Text(stringResource(errorText(failed!!))) else if (p.state.conn == Conn.Online) Loading() else Hint(stringResource(R.string.needs_connection)); return@Column }
        if (x.problem.isNotEmpty()) { Text(x.problem, color = toneColor("need")); TextButton({ d = null; tries++ }) { Text(stringResource(R.string.refresh)) }; return@Column }
        Text(x.key, style = MaterialTheme.typography.titleMedium)
        Hint(x.sub.ifEmpty { stringResource(R.string.report_sub) })
        if (x.last.isNotEmpty()) Hint(x.last)
        OutlinedTextField(text, { text = it.take(x.max) }, Modifier.fillMaxWidth().heightIn(min = 160.dp), label = { Text(stringResource(R.string.report_text)) }, textStyle = MaterialTheme.typography.bodyMedium)
        if (x.states.isNotEmpty()) {
            Hint(stringResource(R.string.report_state))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(to.isNullOrEmpty(), { to = "" }, { Text(stringResource(R.string.report_keep, x.nowName)) })
                for (s in x.states) FilterChip(to == s.id, { to = s.id }, { Text(s.label) })
            }
        }
        Button({
            busy = true
            scope.attempt(c, { busy = false }) {
                try {
                    val r = p.link.command("report", buildMap {
                        put("id", JsonPrimitive(task))
                        put("text", JsonPrimitive(text.trim()))
                        if (!to.isNullOrEmpty()) { put("to", JsonPrimitive(to)); put("from", JsonPrimitive(x.now)) }
                    })
                    text = ""
                    unsent.remove(key)
                    say(c.getString(if (r["waiting"]?.jsonPrimitive?.booleanOrNull == true) R.string.report_waiting else R.string.report_sent, x.key))
                    done()
                } catch (e: java.io.IOException) {
                    // The state there may be another one by now: it is read again, the text stays.
                    d = null; tries++
                    throw e
                }
            }
        }, Modifier.fillMaxWidth(), enabled = p.state.conn == Conn.Online && p.pc.level == "full" && !busy && (text.isNotBlank() || !to.isNullOrEmpty())) { Text(stringResource(if (busy) R.string.sending else R.string.report_send)) }
        if (p.pc.level != "full") Hint(stringResource(R.string.err_level))
    }
}
