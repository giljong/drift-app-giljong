package app.drift.workspace.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.drift.workspace.DriftApp
import app.drift.workspace.newsOf
import app.drift.workspace.R
import app.drift.workspace.link.Pill
import app.drift.workspace.team.Actor
import app.drift.workspace.team.ServerInfo
import app.drift.workspace.team.Space
import app.drift.workspace.team.TeamFailure
import app.drift.workspace.team.TeamTask
import kotlinx.coroutines.Job

private val STATUSES = listOf("todo", "doing", "review", "done", "cancelled")

@Composable
private fun statusName(s: String): String = stringResource(when (s) { "todo" -> R.string.st_todo; "doing" -> R.string.st_doing; "review" -> R.string.st_review; "done" -> R.string.st_done; else -> R.string.st_cancelled })
@Composable
private fun statusPill(s: String) = Pill(statusName(s), when (s) { "doing" -> "work"; "review" -> "review"; "done" -> "ok"; else -> "rest" })
@Composable
private fun runText(t: TeamTask, s: Space): String? = t.run?.let { r ->
    val state = stringResource(when (r.state) { "working" -> R.string.run_working; "waiting" -> R.string.run_waiting; "done" -> R.string.run_done; "failed" -> R.string.run_failed; else -> R.string.run_stopped })
    "${r.agent} (${s.nameOf(r.userId)}) · $state"
}
/** People and the AIs that work for them are told apart by name. */
@Composable
private fun who(a: Actor, s: Space): String = a.agent?.let { stringResource(R.string.by_ai, it, s.nameOf(a.userId)) } ?: s.nameOf(a.userId)

@Composable
fun TeamScreen(app: DriftApp, open: (String) -> Unit) {
    val saved by app.saved.collectAsStateWithLifecycle()
    val account = saved.team ?: return SignIn(app)
    val st by app.team.state.collectAsStateWithLifecycle()
    var at by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf("mine") }
    var writing by rememberSaveable { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    val space = st.spaces.find { it.id == at } ?: st.spaces.firstOrNull()
    val me = account.user?.id
    LaunchedEffect(Unit) { app.team.refresh() }
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val fresh = st.notices.filter { !it.read }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item("server") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) { Text(account.server.ifEmpty { account.url }, style = MaterialTheme.typography.titleSmall); Hint(account.user?.let { "${it.name} · ${it.email}" } ?: "") }
                TextButton({ leaving = true }) { Text(stringResource(R.string.sign_out)) }
            }
            if (st.problem.isNotEmpty()) {
                val stale = if (st.syncedAt > 0) stringResource(R.string.team_since, clock(st.syncedAt)) else ""
                Text("${stringResource(errorText(TeamFailure(st.problem)))} $stale", color = toneColor("need"), style = MaterialTheme.typography.bodySmall)
                if (st.problem == "signed_out" || st.problem == "account_disabled") Button({ app.team.signOut() }) { Text(stringResource(R.string.sign_in_again)) }
                else { Hint(stringResource(R.string.team_personal_ok)); TextButton({ app.team.refresh() }) { Text(stringResource(R.string.retry)) } }
            }
        }
        if (space == null) { item("none") { if (st.loading) Loading() else if (st.problem.isEmpty()) Hint(stringResource(R.string.no_space)) }; return@LazyColumn }
        if (st.spaces.size > 1) item("spaces") { Picker(space.name, st.spaces.map { it.id to it.name }) { at = it } }
        if (fresh.isNotEmpty()) item("news") {
            Panel {
                Text(stringResource(R.string.news), style = MaterialTheme.typography.titleSmall)
                for (n in fresh.take(6)) Column(Modifier.fillMaxWidth().clickable { scope.attempt(c) { app.team.readNotices(listOf(n.id)) }; n.taskId?.let { open("teamtask/${n.workspaceId}/$it") } }.padding(vertical = 6.dp)) {
                    val s = st.spaces.find { it.id == n.workspaceId } ?: space
                    Hint("${stringResource(newsOf(n.kind), who(n.actor, s))} · ${clock(n.at)}")
                    Text(n.text, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                TextButton({ scope.attempt(c) { app.team.readNotices(fresh.map { it.id }) } }) { Text(stringResource(R.string.read_all)) }
            }
        }
        item("filter") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for ((k, l) in listOf("mine" to R.string.f_mine, "open" to R.string.f_open, "closed" to R.string.f_closed)) FilterChip(filter == k, { filter = k }, { Text(stringResource(l)) })
                TextButton({ writing = !writing }) { Text(stringResource(R.string.team_new)) }
            }
            if (writing) NewTeamTask(app, space) { writing = false }
        }
        val tasks = space.tasks.filter { t -> val closed = t.status == "done" || t.status == "cancelled"; when (filter) { "closed" -> closed; "mine" -> !closed && (t.assigneeId == me || t.run?.userId == me); else -> !closed } }.sortedByDescending { it.updatedAt }
        if (tasks.isEmpty()) item("empty") { Hint(stringResource(R.string.no_tasks), Modifier.padding(vertical = 16.dp)) }
        items(tasks, { it.id }) { t ->
            Surface({ open("teamtask/${space.id}/${t.id}") }, Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainer) {
                Column(Modifier.padding(14.dp), Arrangement.spacedBy(5.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Text("#${t.number} ${t.title}", Modifier.weight(1f), fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis); PillView(statusPill(t.status)) }
                    Hint(listOfNotNull(t.assigneeId?.let { space.nameOf(it) } ?: stringResource(R.string.nobody), runText(t, space), space.projects.find { it.id == t.projectId }?.name, clock(t.updatedAt)).joinToString(" · "))
                }
            }
        }
    }
    if (leaving) Confirm(stringResource(R.string.sign_out), stringResource(R.string.sign_out_sub), stringResource(R.string.sign_out), onNo = { leaving = false }) { app.team.signOut() }
}

@Composable
private fun NewTeamTask(app: DriftApp, s: Space, done: () -> Unit) = Panel {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var title by rememberSaveable { mutableStateOf("") }
    var body by rememberSaveable { mutableStateOf("") }
    var to by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    OutlinedTextField(title, { title = it.take(200) }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.team_title)) }, singleLine = true)
    OutlinedTextField(body, { body = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.team_body)) }, minLines = 3, trailingIcon = { MicButton { body = joinText(body, it) } })
    val nobody = stringResource(R.string.nobody)
    Field(R.string.assignee) { Picker(if (to.isEmpty()) nobody else s.nameOf(to), listOf("" to nobody) + s.members.filter { it.active }.map { it.id to it.name }) { to = it } }
    Hint(stringResource(R.string.team_sees))
    Button({ busy = true; scope.attempt(c, { busy = false }) { app.team.create(s.id, title.trim(), body.trim(), null, to.ifEmpty { null }); done() } }, enabled = !busy && title.isNotBlank()) { Text(stringResource(R.string.team_create)) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TeamTaskScreen(app: DriftApp, spaceId: String, id: String, open: (String) -> Unit) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val st by app.team.state.collectAsStateWithLifecycle()
    val saved by app.saved.collectAsStateWithLifecycle()
    val s = st.spaces.find { it.id == spaceId }
    val t = s?.tasks?.find { it.id == id } ?: return Column(Modifier.padding(16.dp)) { if (st.syncedAt == 0L && st.problem.isEmpty()) Loading() else Text(stringResource(R.string.err_not_found)) }
    val online = st.problem.isEmpty()
    val me = saved.team?.user?.id
    LaunchedEffect(id) { val mine = app.team.state.value.notices.filter { it.taskId == id && !it.read }.map { it.id }; scope.attempt(c) { app.team.readNotices(mine) } }
    fun edit(vararg p: Pair<String, String?>) { scope.attempt(c) { app.team.edit(s.id, t, *p) } }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            item("head") {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (!online) Text(stringResource(R.string.team_since, clock(st.syncedAt)), color = toneColor("need"), style = MaterialTheme.typography.bodySmall)
                    Text("#${t.number} ${t.title}", style = MaterialTheme.typography.titleLarge)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Picker(statusName(t.status), STATUSES.map { it to statusName(it) }, online) { edit("status" to it) }
                        val nobody = stringResource(R.string.nobody)
                        Picker(t.assigneeId?.let { s.nameOf(it) } ?: nobody, listOf("" to nobody) + s.members.filter { it.active }.map { it.id to it.name }, online) { edit("assigneeId" to it.ifEmpty { null }) }
                    }
                    runText(t, s)?.let { Hint(it) }
                    Hint(stringResource(R.string.requester, s.nameOf(t.requesterId)))
                    if (t.status != "done" && t.status != "cancelled") {
                        val busyOther = t.run?.let { it.userId != me && (it.state == "working" || it.state == "waiting") } == true
                        val label = @Composable { Text(stringResource(R.string.give_to_ai)) }
                        if (busyOther) FilledTonalButton({ open("new/${s.id}/$id") }) { label() } else Button({ open("new/${s.id}/$id") }) { label() }
                        Hint(stringResource(R.string.team_private))
                    }
                }
            }
            if (t.body.isNotBlank()) item("body") { Panel { Markdown(t.body) } }
            items(s.results.filter { it.taskId == id }.sortedByDescending { it.at }, { "r-${it.id}" }) { r ->
                Panel {
                    Text("${stringResource(R.string.result)} · ${who(r.actor, s)}", style = MaterialTheme.typography.titleSmall); Hint(clock(r.at)); Markdown(r.text)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) { for (f in r.files) FilledTonalButton({ scope.attempt(c) { val to = cacheFile(c, "team/${f.id}", f.name); app.team.download(s.id, f, to); openFile(c, to) } }, enabled = online) { Text(f.name, maxLines = 1, overflow = TextOverflow.MiddleEllipsis) } }
                }
            }
            items(s.messages.filter { it.taskId == id }, { "m-${it.id}" }) { m -> Column { Hint("${who(m.actor, s)} · ${clock(m.at)}"); Markdown(m.text) } }
        }
        SayBar("team-$id", stringResource(R.string.comment), online, attach = false) { text, _, _ -> app.team.say(s.id, id, text) }
    }
}

@Composable
private fun SignIn(app: DriftApp) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var url by rememberSaveable { mutableStateOf("") }
    var found by remember { mutableStateOf<Pair<String, ServerInfo>?>(null) }
    var joining by rememberSaveable { mutableStateOf(false) }
    var email by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    // Not saved anywhere, also not when the screen turns.
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var sso by remember { mutableStateOf<Job?>(null) }
    fun go(work: suspend () -> Unit): Job { busy = true; return scope.attempt(c, { busy = false; sso = null }, work) }
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.team_intro))
        Hint(stringResource(R.string.team_intro_sub))
        val f = found
        if (f == null) {
            OutlinedTextField(url, { url = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.server_address)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
            Button({ go { found = app.team.probe(url) } }, enabled = !busy && url.isNotBlank()) { Text(stringResource(R.string.next)) }
        } else {
            Text(f.second.name, style = MaterialTheme.typography.titleMedium)
            Hint(f.first)
            f.second.auth.oidc?.let { o ->
                if (sso != null) { Hint(stringResource(R.string.sso_wait)); TextButton({ sso?.cancel() }) { Text(stringResource(R.string.cancel)) } }
                else Button({ sso = go { app.team.sso(f.first, f.second) { at -> c.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(at))) } } }, enabled = !busy) { Text(stringResource(R.string.sso_with, o.label)) }
            }
            if (f.second.auth.password) {
                if (joining) {
                    OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.invite_code)) }, singleLine = true)
                    OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.your_name)) }, singleLine = true)
                }
                OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.email)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(if (joining) R.string.password_new else R.string.password)) }, singleLine = true, visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                FilledTonalButton({ go { if (joining) app.team.join(f.first, f.second, code, email, name, password) else app.team.login(f.first, f.second, email, password) } }, enabled = !busy && email.isNotBlank() && password.isNotEmpty() && (!joining || (code.isNotBlank() && name.isNotBlank()))) { Text(stringResource(if (joining) R.string.join else R.string.sign_in)) }
                TextButton({ joining = !joining }) { Text(stringResource(if (joining) R.string.have_account else R.string.have_code)) }
            }
            TextButton({ found = null }) { Text(stringResource(R.string.other_server)) }
        }
        if (busy && sso == null) Loading()
    }
}
