package app.drift.workspace.ui

import android.net.Uri
import androidx.compose.material3.OutlinedCard
import androidx.compose.foundation.BorderStroke
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.HorizontalDivider
import androidx.compose.foundation.background
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.drift.workspace.DriftApp
import app.drift.workspace.PcView
import app.drift.workspace.R
import app.drift.workspace.link.Conn
import app.drift.workspace.link.Decision
import app.drift.workspace.link.Pill
import app.drift.workspace.link.ProjectRow
import app.drift.workspace.link.STAGES
import app.drift.workspace.link.Section
import app.drift.workspace.link.TaskRow
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonPrimitive

@Composable
fun connText(p: PcView): String = when (p.state.conn) {
    Conn.Online -> stringResource(R.string.conn_online)
    Conn.Connecting -> stringResource(R.string.conn_connecting)
    Conn.Offline -> if (p.state.since > 0) stringResource(R.string.conn_offline_since, clock(p.state.since)) else stringResource(R.string.conn_offline)
    Conn.Removed -> stringResource(R.string.conn_removed)
    Conn.Outdated -> stringResource(R.string.conn_outdated)
    Conn.OtherKey -> stringResource(R.string.conn_other_key)
}

@Composable
fun Dot(conn: Conn) = Surface(Modifier.size(8.dp), CircleShape, toneColor(when (conn) { Conn.Online -> "ok"; Conn.Connecting -> "need"; else -> "bad" })) {}

/** Says it whenever what is on screen may be old. */
@Composable
fun StaleNote(p: PcView) {
    if (p.state.conn != Conn.Online) Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) { Dot(p.state.conn); Hint("${p.pc.name} · ${connText(p)}") }
}

@Composable
fun NoPc(open: (String) -> Unit) = Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(28.dp), Arrangement.spacedBy(14.dp, Alignment.CenterVertically)) {
    Text(stringResource(R.string.welcome), style = MaterialTheme.typography.headlineSmall)
    Text(stringResource(R.string.welcome_sub), color = MaterialTheme.colorScheme.onSurfaceVariant)
    MainButton({ open("pair") }) { Text(stringResource(R.string.add_pc)) }
}

@Composable
fun TaskList(app: DriftApp, pcs: List<PcView>, selected: String, open: (String) -> Unit) {
    if (pcs.isEmpty()) return NoPc(open)
    val saved by app.saved.collectAsStateWithLifecycle()
    var only by rememberSaveable { mutableStateOf("") }
    var words by rememberSaveable { mutableStateOf("") }
    var finding by rememberSaveable { mutableStateOf(false) }
    var archived by rememberSaveable { mutableStateOf(false) }
    var allProjects by rememberSaveable { mutableStateOf(false) }
    var page by rememberSaveable { mutableStateOf("work") }
    val every = pcs.flatMap { p -> p.state.snapshot.allProjects.map { p to it } }
    val project = every.find { (p, x) -> p.pc.id == saved.settings.projectPc && x.dir == saved.settings.projectDir }
    fun pick(x: Pair<PcView, ProjectRow>?) { words = ""; finding = false; archived = false; app.settings { it.copy(projectPc = x?.first?.pc?.id.orEmpty(), projectDir = x?.second?.dir.orEmpty()) } }
    val shown = if (project != null) listOf(project.first) else pcs.filter { only.isEmpty() || it.pc.id == only }.ifEmpty { pcs }
    // Only where a computer is signed in to a service that work is kept in.
    val withIssues = shown.any { it.state.snapshot.issues }
    LaunchedEffect(withIssues, shown.all { it.state.conn == Conn.Online }) { if (page == "issues" && !withIssues && shown.all { it.state.conn == Conn.Online }) page = "work" }
    val mine = shown.flatMap { p -> p.state.snapshot.rows.filter { project == null || it.folder == project.second.dir }.map { p to it } }.sortedByDescending { it.second.updatedAt }
    val rows = mine.filter { it.second.matches(words) }
    // Each task stands once, where its state puts it; what is new says so on its card, as in the window.
    val rest = rows
    // A review that found something, or no longer holds, is nothing that has ended well or only waits.
    val checks = rest.filter { it.second.check && !it.second.archived }
    val live = rest.filter { !it.second.archived && !it.second.check && it.second.at != "finished" }
    val done = rest.filter { if (archived) it.second.archived else !it.second.archived && !it.second.check && it.second.at == "finished" }.sortedByDescending { it.second.brief.isNotEmpty() }
    val card: @Composable (Pair<PcView, TaskRow>) -> Unit = { (p, x) -> TaskCard(p, x, pcs.size > 1, project == null, selected == "task/${p.pc.id}/${x.id}") { open("task/${p.pc.id}/${x.id}") } }
    // The list keeps its place by item, so what comes in above the first one would stay out of sight.
    val at = rememberLazyListState()
    DisposableEffect(live.map { it.second.id to it.second.at }, shown.map { it.state.conn }) {
        if (at.firstVisibleItemIndex == 0 && at.firstVisibleItemScrollOffset == 0) at.requestScrollToItem(0)
        onDispose { }
    }
    // Another project starts at its own beginning.
    var last by rememberSaveable { mutableStateOf(project?.second?.dir) }
    LaunchedEffect(project?.second?.dir) { if (last != project?.second?.dir) { last = project?.second?.dir; at.scrollToItem(0) } }
    BackHandler(project != null && selected == "tasks") { pick(null) }
    LazyColumn(Modifier.fillMaxSize(), at, contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 96.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        item("project") { ProjectBar(every, project, pcs.size > 1, open, ::pick) }
        item("page") {
            Row(Modifier.padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Pages(page, withIssues) { page = it } }
                if (page == "work" && mine.size > 6) IconButton({ finding = !finding; if (!finding) words = "" }) { Icon(if (finding) Icons.Default.Clear else Icons.Default.Search, stringResource(if (finding) R.string.clear else R.string.search_tasks)) }
            }
        }
        if (page != "work") {
            for (p in shown) {
                if (p.state.conn != Conn.Online) item("stale-${p.pc.id}") { StaleNote(p) }
                if (page == "issues") { if (p.state.snapshot.issues) item("issues-${p.pc.id}-${project?.second?.dir}") { IssuesPage(p, project?.second?.dir.orEmpty(), shown.size > 1, open) } }
                else item("page-$page-${p.pc.id}-${project?.second?.dir}") { SpacePage(p, page, project?.second?.dir.orEmpty(), shown.size > 1) { open("task/${p.pc.id}/$it") } }
            }
            return@LazyColumn
        }
        if (project == null && pcs.size > 1) item("filter") {
            Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                FilterChip(only.isEmpty(), { only = "" }, { Text(stringResource(R.string.all_pcs)) })
                for (p in pcs) FilterChip(only == p.pc.id, { only = p.pc.id }, { Text(p.pc.name) }, leadingIcon = { Dot(p.state.conn) })
            }
        }
        for (p in shown) if (p.state.conn != Conn.Online) item("stale-${p.pc.id}") { StaleNote(p) }
        if (finding) item("search") {
            val here = remember { FocusRequester() }
            LaunchedEffect(Unit) { if (words.isEmpty()) here.requestFocus() }
            OutlinedTextField(words, { words = it }, Modifier.fillMaxWidth().focusRequester(here), placeholder = { Text(stringResource(R.string.search_tasks)) }, singleLine = true, leadingIcon = { Icon(Icons.Default.Search, null) })
        }
        if (mine.isEmpty()) item("empty") { Hint(stringResource(R.string.no_tasks), Modifier.padding(vertical = 24.dp)) }
        else if (rows.isEmpty()) item("nothing") { Hint(stringResource(R.string.no_match), Modifier.padding(vertical = 24.dp)) }
        val need = live.filter { it.second.at == "need" }
        if (need.isNotEmpty()) { item("stage-need") { StageTitle("need", need.size) }; items(need, { "${it.first.pc.id}/${it.second.id}" }) { card(it) } }
        if (checks.isNotEmpty()) { item("stage-checks") { StageTitle("checks", checks.size) }; items(checks, { "${it.first.pc.id}/${it.second.id}" }) { card(it) } }
        for (s in STAGES.drop(1)) {
            val at2 = live.filter { it.second.at == s }
            if (at2.isEmpty()) continue
            item("stage-$s") { StageTitle(s, at2.size) }
            items(at2, { "${it.first.pc.id}/${it.second.id}" }) { card(it) }
        }
        // How each project stands comes after the tasks themselves: the chips above lead there, too.
        val here = every.filter { (p, _) -> p in shown }.sortedByDescending { (_, x) -> (if (x.need > 0) 4 else 0) + (if (x.working > 0) 2 else 0) + (if (x.waiting > 0) 1 else 0) }
        if (project == null && words.isEmpty() && here.size > 1) {
            item("projects") { Row(Modifier.padding(start = 4.dp, top = 20.dp, bottom = 4.dp).semantics { heading() }, Arrangement.spacedBy(8.dp)) { Text(stringResource(R.string.projects), style = MaterialTheme.typography.titleSmall); Hint(here.size.toString()) } }
            items(if (allProjects) here else here.take(4), { "p-${it.first.pc.id}/${it.second.dir}" }) { x -> ProjectCard(x.first, x.second, pcs.size > 1) { pick(x) } }
            if (here.size > 4) item("projects-more") { TextButton({ allProjects = !allProjects }) { Text(if (allProjects) stringResource(R.string.collapse) else stringResource(R.string.more_n, here.size - 4)) } }
        }
        if (rest.any { it.second.finished }) item("done") {
            Row(Modifier.fillMaxWidth().padding(top = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(if (archived) R.string.group_archived else R.string.group_done), Modifier.weight(1f).padding(start = 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleSmall)
                TextButton({ archived = !archived }) { Text(stringResource(if (archived) R.string.group_done else R.string.group_archived)) }
            }
        }
        items(done, { "${it.first.pc.id}/${it.second.id}" }) { card(it) }
    }
}

/** The same pages as in the window: the tasks, who is in session, and what came out. */
@Composable
private fun Pages(now: String, issues: Boolean, pick: (String) -> Unit) {
    val all = listOf("work" to R.string.page_work, "sessions" to R.string.page_sessions, "results" to R.string.page_results) + if (issues || now == "issues") listOf("issues" to R.string.page_issues) else emptyList()
    TextTabs(all.map { (id, label) -> id to stringResource(label) }, now, pick = pick)
}

/** Read again whenever something moves on the computer, so it never tells of an earlier state. */
@Composable
private fun SpacePage(p: PcView, page: String, project: String, withPc: Boolean, open: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    var sections by remember(page, project) { mutableStateOf<List<Section>?>(null) }
    var failed by remember(page, project) { mutableStateOf<Throwable?>(null) }
    val moved = p.state.snapshot.rows.filter { project.isEmpty() || it.folder == project }.map { listOf(it.id, it.updatedAt, it.pulse) }.hashCode()
    LaunchedEffect(page, project, p.state.conn, moved) {
        if (p.state.conn != Conn.Online) return@LaunchedEffect
        // Steps come in bursts: one look after the last of them is enough.
        if (sections != null) delay(700)
        try { sections = p.link.space(page, project); failed = null } catch (e: java.io.IOException) { failed = e }
    }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (withPc) Text(p.pc.name, style = MaterialTheme.typography.titleSmall)
        val s = sections
        if (s == null) { if (p.state.conn == Conn.Online) failed?.let { Text(stringResource(errorText(it))) } ?: Loading() else Hint(stringResource(R.string.needs_connection)) }
        else for (x in s) Panel { Text(x.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall); Blocks(x.blocks, p.link, scope, open) }
    }
}

/** Which project the list is of; the others are one tap away, also when one of them needs the user. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun ProjectBar(every: List<Pair<PcView, ProjectRow>>, now: Pair<PcView, ProjectRow>?, withPc: Boolean, open: (String) -> Unit, pick: (Pair<PcView, ProjectRow>?) -> Unit) {
    var choosing by rememberSaveable { mutableStateOf(false) }
    if (every.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // Those that need the user first. The order holds while it is looked at: nothing moves away under a finger.
        val order = remember(every.map { "${it.first.pc.id}/${it.second.dir}" }.toSet()) {
            every.sortedWith(compareBy({ if (it.second.need > 0) 0 else if (it.second.working > 0) 1 else 2 }, { it.second.name.lowercase() })).map { it.first.pc.id to it.second.dir }
        }
        Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            // All of them with how they stand.
            FilledTonalIconButton({ choosing = true }) { Icon(Icons.AutoMirrored.Filled.List, stringResource(R.string.switch_project)) }
            FilterChip(now == null, { pick(null) }, { Text(stringResource(R.string.all_short)) })
            for (x in every.sortedBy { order.indexOf(it.first.pc.id to it.second.dir) }) {
                val (p, r) = x
                FilterChip(now?.second?.dir == r.dir && now.first.pc.id == p.pc.id, { pick(x) }, { Text(r.name, maxLines = 1) },
                    trailingIcon = if (r.need > 0) ({ Text(r.need.toString(), color = toneColor("need"), fontWeight = FontWeight.SemiBold) }) else null)
            }
        }
        // What waits in other projects stands on their chips and on the tab below.
        if (now != null) Row(verticalAlignment = Alignment.CenterVertically) {
            val (p, x) = now
            Hint(listOf(if (withPc) p.pc.name else "", x.path).filter { it.isNotEmpty() }.joinToString(" · "), Modifier.weight(1f), lines = 1)
            TextButton({ open("notes/${p.pc.id}/${Uri.encode(x.dir)}") }) { Text(stringResource(R.string.notes)) }
            TextButton({ open("usage/${p.pc.id}/${Uri.encode(x.dir)}") }) { Text(stringResource(R.string.usage)) }
        }
    }
    if (choosing) ModalBottomSheet({ choosing = false }) {
        LazyColumn(contentPadding = PaddingValues(16.dp, 0.dp, 16.dp, 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item { Surface({ choosing = false; pick(null) }, Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = if (now == null) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent) { Text(stringResource(R.string.all_projects), Modifier.padding(14.dp), fontWeight = FontWeight.Medium) } }
            items(every, { "${it.first.pc.id}/${it.second.dir}" }) { x -> ProjectCard(x.first, x.second, withPc, now?.second?.dir == x.second.dir && now.first.pc.id == x.first.pc.id) { choosing = false; pick(x) } }
        }
    }
}

@Composable
private fun ProjectCard(p: PcView, x: ProjectRow, withPc: Boolean, selected: Boolean = false, pick: () -> Unit) = Surface(pick, Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainer) {
    Column(Modifier.padding(14.dp), Arrangement.spacedBy(4.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(x.name, Modifier.weight(1f), fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (x.need > 0) PillView(Pill(stringResource(R.string.waiting_n, x.need), "need"))
            if (x.check > 0) Text(stringResource(R.string.checks_n, x.check), style = MaterialTheme.typography.labelMedium, color = toneColor("review"))
            if (x.working > 0) PillView(Pill(stringResource(R.string.working_n, x.working), "work"))
            if (x.waiting > 0) PillView(Pill(stringResource(R.string.queued_n, x.waiting), "rest"))
        }
        // What the user has to look at comes before what goes on by itself.
        if (x.ask.isNotEmpty()) Text(x.ask, style = MaterialTheme.typography.bodySmall, color = toneColor("need"), maxLines = 2, overflow = TextOverflow.Ellipsis)
        val line = x.live.ifEmpty { if (x.ask.isEmpty()) x.last else "" }
        if (line.isNotEmpty()) Text(line, style = MaterialTheme.typography.bodySmall, color = if (x.live.isEmpty()) MaterialTheme.colorScheme.onSurfaceVariant else toneColor("work"), maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (withPc) Hint(p.pc.name)
    }
}

@Composable
private fun StageTitle(stage: String, n: Int) = Row(Modifier.padding(start = 4.dp, top = 16.dp, bottom = 2.dp).semantics { heading() }, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
    Text(stringResource(when (stage) { "need" -> R.string.group_need; "checks" -> R.string.group_checks; "checking" -> R.string.group_checking; "waiting" -> R.string.group_waiting; else -> R.string.group_live }), style = MaterialTheme.typography.titleSmall, color = if (stage == "need") toneColor("need") else MaterialTheme.colorScheme.onSurface)
    Text(n.toString(), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** One task as a line, as in the window: its name, and below it the state in words with what is behind it. */
@Composable
private fun TaskCard(p: PcView, x: TaskRow, withPc: Boolean, withProject: Boolean, selected: Boolean, open: () -> Unit) = Surface(
    open, Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = if (selected) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent,
) {
    Column {
    Column(Modifier.fillMaxWidth().padding(4.dp, 10.dp)) {
      Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(x.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
        val more = if (x.live.isNotEmpty() && x.waiting == 0) x.live else x.note
        val qa = x.qa
        val qaColor = toneColor(qa?.tone ?: "rest")
        val stateColor = if (x.status.tone == "ok" || x.status.tone == "rest") MaterialTheme.colorScheme.onSurfaceVariant else toneColor(x.status.tone)
        Text(buildAnnotatedString {
            withStyle(SpanStyle(color = stateColor, fontWeight = FontWeight.SemiBold)) { append(x.status.text) }
            if (qa != null) { append(" · "); withStyle(SpanStyle(color = qaColor)) { append(qa.text) } }
            if (more.isNotEmpty() && more != x.status.text) append(" · $more")
        }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
        val count = if (x.total > 0) stringResource(R.string.subtasks, x.done, x.total) else ""
        val files = if (x.files > 0) stringResource(R.string.files_n, x.files) else ""
        val wait = if (x.waiting > 1) stringResource(R.string.waiting_n, x.waiting) else ""
        // What tells tasks apart comes first; the end of the line may be cut.
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            // Not looked at yet, the same dot as in the window; what happened is said above.
            if (x.brief == "stopped" || x.brief == "done") stringResource(if (x.brief == "done") R.string.new_result else R.string.new_stop).let { s -> androidx.compose.foundation.layout.Box(Modifier.size(6.dp).background(MaterialTheme.colorScheme.primary, androidx.compose.foundation.shape.CircleShape).semantics { contentDescription = s }) }
            Text(listOf(if (withProject) x.project else "", clock(x.updatedAt), wait, count, files, x.team, if (withPc) p.pc.name else "", x.who).filter { it.isNotEmpty() }.joinToString(" · "), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
      }
    }
    HorizontalDivider(Modifier.padding(horizontal = 4.dp), color = MaterialTheme.colorScheme.outlineVariant)
    }
}

@Composable
fun DecisionList(pcs: List<PcView>, open: (String) -> Unit) {
    if (pcs.isEmpty()) return NoPc(open)
    val all = pcs.flatMap { p -> p.state.snapshot.decisions.map { p to it } }
    Column(Modifier.fillMaxSize()) {
    Column(Modifier.padding(horizontal = 16.dp)) { for (p in pcs) StaleNote(p) }
    // Keeps its place when another decision comes in: an answer must not move under the finger.
    LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 32.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (all.isEmpty()) item("none") { Hint(stringResource(if (pcs.any { it.state.conn == Conn.Online }) R.string.no_decisions else R.string.unknown_decisions), Modifier.padding(vertical = 24.dp)) }
        items(all, { "${it.first.pc.id}/${it.second.id}" }) { (p, d) ->
            val project = p.state.snapshot.rows.find { it.id == d.rootId }?.project.orEmpty()
            DecisionCard(p, d, listOf(project, if (pcs.size > 1) p.pc.name else "").filter { it.isNotEmpty() }.joinToString(" · ")) { open("task/${p.pc.id}/${d.taskId}") } }
    }
    }
}

/** One thing the user decides. Only a connected computer takes an answer, and it takes one. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DecisionCard(p: PcView, d: Decision, where: String = "", /** Words for it are written in the bar below. */ below: Boolean = false, openTask: (() -> Unit)?) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember(d.id) { mutableStateOf(false) }
    val draft = "say/${p.pc.id}/decision-${d.id}"
    var words by rememberSaveable(d.id) { mutableStateOf(unsent[draft]?.first.orEmpty()) }
    KeepUnsent(draft) { words to emptyList() }
    // After a review its findings come first; words of one's own are one tap away, as in the window.
    var writing by rememberSaveable(d.id) { mutableStateOf(d.kind != "qa" || words.isNotBlank()) }
    var focusNow by remember(d.id) { mutableStateOf(false) }
    val field = remember(d.id) { FocusRequester() }
    LaunchedEffect(focusNow) { if (focusNow) field.requestFocus() }
    // To start a task needs what a new task needs; the other answers do not.
    val may = p.state.conn == Conn.Online && p.pc.level != "view" && (d.kind != "start" || p.pc.level == "full") && !busy
    fun answer(option: String?) {
        if (!may || p.link.state.value.snapshot.decisions.none { it.id == d.id }) return
        busy = true
        scope.attempt(c, { busy = false }) {
            val r = p.link.command("decide", buildMap {
                put("id", JsonPrimitive(d.id))
                if (option != null) put("option", JsonPrimitive(option))
                if (words.isNotBlank()) put("text", JsonPrimitive(words.trim()))
            })
            if (r["unsaved"] != null) say(c.getString(R.string.not_saved_yet))
            words = ""
        }
    }
    Panel {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(d.title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, color = toneColor("need"))
            Hint(clock(d.at))
        }
        if (openTask != null) Text(listOf(d.task, where).filter { it.isNotEmpty() }.joinToString(" · "), Modifier.clickable(onClick = openTask).padding(vertical = 2.dp), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (d.line.isNotEmpty() && d.line != d.text) Text(d.line, style = MaterialTheme.typography.bodyMedium)
        if (d.text.isNotEmpty()) Markdown(d.text)
        if (d.code.isNotEmpty()) Code(d.code, wrap = true) // all of it is in view before the user allows it
        if (d.risks.isNotEmpty()) Text(d.risks, color = toneColor("bad"), style = MaterialTheme.typography.bodySmall)
        for (f in d.facts) Column { Hint(f.getOrElse(0) { "" }); Text(f.getOrElse(1) { "" }, style = MaterialTheme.typography.bodySmall) }
        if (d.consent.isNotEmpty()) Text(d.consent, color = toneColor("need"), style = MaterialTheme.typography.bodySmall)
        // Answers that need a word of explanation are read before they are picked.
        val told = d.options.any { it.detail.isNotEmpty() }
        if (told) for (o in d.options) OutlinedCard({ answer(o.id) }, Modifier.fillMaxWidth(), enabled = may, border = BorderStroke(1.dp, if (o.recommended) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant)) {
            Column(Modifier.padding(14.dp, 10.dp), Arrangement.spacedBy(2.dp)) {
                Text(if (o.recommended) stringResource(R.string.recommended, o.label) else o.label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = if (o.tone == "danger") MaterialTheme.colorScheme.error else Color.Unspecified)
                if (o.detail.isNotEmpty()) Hint(o.detail)
            }
        }
        if (d.write.isNotEmpty() && !below && writing) OutlinedTextField(words, { words = it.take(4000) }, Modifier.fillMaxWidth().focusRequester(field), enabled = may, label = { Text(d.write) }, trailingIcon = { MicButton { words = joinText(words, it) } }, maxLines = 6)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val main = d.options.find { it.tone == "primary" } ?: d.options.find { it.recommended }
            if (!told) for (o in d.options) {
                val text = @Composable { Text(o.label + if (o.recommended && d.options.size > 1) " ★" else "") }
                val m = if (o.recommended) stringResource(R.string.recommended, o.label).let { s -> Modifier.semantics { contentDescription = s } } else Modifier
                if (o === main) MainButton({ answer(o.id) }, m, enabled = may) { text() }
                else if (o.tone == "danger") LineButton({ answer(o.id) }, m, enabled = may) { Text(o.label, color = if (may) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outline) }
                else SoftButton({ answer(o.id) }, m, enabled = may) { text() }
            }
            if (d.write.isNotEmpty() && !below && !writing) SoftButton({ writing = true; focusNow = true }, enabled = may) { Text(d.write) }
            if (words.isNotBlank() && d.kind != "approval") MainButton({ answer(null) }, enabled = may) { Text(stringResource(R.string.send)) }
        }
        if (d.note.isNotEmpty()) Hint(d.note)
        if (p.state.conn != Conn.Online) Hint(stringResource(R.string.needs_connection)) else if (p.pc.level == "view" || (d.kind == "start" && p.pc.level != "full")) Hint(stringResource(R.string.err_level))
    }
}

@Composable
fun Loading() = Box(Modifier.fillMaxWidth().padding(24.dp)) { LinearProgressIndicator(Modifier.fillMaxWidth()) }
