package app.drift.workspace.ui

import android.net.Uri
import kotlinx.coroutines.launch
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.size
import android.text.format.DateUtils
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.*
import androidx.compose.foundation.BorderStroke
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.TextField
import androidx.compose.ui.platform.LocalConfiguration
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
import app.drift.workspace.link.ChatItem
import app.drift.workspace.link.Section
import app.drift.workspace.link.Conn
import app.drift.workspace.link.Diff
import app.drift.workspace.link.Flow
import app.drift.workspace.link.FlowItem
import app.drift.workspace.link.Pill
import app.drift.workspace.link.TaskDetail
import java.io.File
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

@Composable
private fun minutes(ms: Long): String = (ms / 60_000).toInt().let { if (it >= 60) stringResource(R.string.hours_minutes, it / 60, it % 60) else stringResource(R.string.minutes, it) }

/** A computer that has given this phone up, or is gone from it, leaves nothing here. */
fun forgetExcept(pcs: Set<String>) {
    fun mine(place: String) = place.split("/").getOrNull(1) in pcs
    instructionSends.keys.removeAll { !mine(it) }
    unsent.keys.removeAll { !mine(it) }; seen.keys.removeAll { !mine(it) }; seenFlow.keys.removeAll { !mine(it) }; seenIssues.keys.removeAll { !mine(it) }; titles.keys.toList().filterNot(::mine).forEach(titles::remove)
}

/** Written and not sent yet, by place: looking something up elsewhere does not cost it. */
val unsent = HashMap<String, Pair<String, List<File>>>()
private val instructionSends = HashMap<String, InstructionSend>()

@Composable
fun KeepUnsent(key: String, now: () -> Pair<String, List<File>>) = LaunchedEffect(key) {
    snapshotFlow(now).collect { if (it.first.isEmpty() && it.second.isEmpty()) unsent.remove(key) else unsent[key] = it }
}

/** What the bar at the top calls a place, once it is known. The latest look at a task stays, so that coming back to it shows it at once. */
val titles = mutableStateMapOf<String, String>()
private val seen = object : LinkedHashMap<String, TaskDetail>(16, 0.75f, true) { override fun removeEldestEntry(e: Map.Entry<String, TaskDetail>) = size > 12 }
private val seenFlow = object : LinkedHashMap<String, Flow>(16, 0.75f, true) { override fun removeEldestEntry(e: Map.Entry<String, Flow>) = size > 4 }

/** Ways to start a task that waits; they stand with the reason it waits. */
private val STARTS = setOf("start", "worktree", "over", "first")

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
fun TaskScreen(p: PcView, id: String, open: (String) -> Unit) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val place = "task/${p.pc.id}/$id"
    val sending = remember(place) { instructionSends.getOrPut(place) { InstructionSend() } }
    val box = (c.applicationContext as app.drift.workspace.DriftApp).outgoing.of(p.pc.id, id)
    var x by remember(p.pc.id, id) { mutableStateOf(seen[place].takeIf { p.state.conn != Conn.Removed }) }
    var failed by remember(p.pc.id, id) { mutableStateOf<Throwable?>(null) }
    var tries by remember { mutableIntStateOf(0) }
    val snap = p.state.snapshot
    val root = x?.rootId ?: id
    // Loaded again whenever the computer says that this task or its decisions changed.
    val mark = snap.rows.find { it.id == root } to snap.decisions.filter { it.rootId == root }.map { it.id }
    var displayedReceipt by remember(place, mark, p.state.conn) { mutableStateOf("") }
    LaunchedEffect(p.pc.id, id, mark, p.state.conn, tries) {
        if (p.state.conn == Conn.Online) try {
            x = p.link.task(id, box.failedIds()).also { seen[place] = it; titles[place] = it.title; box.arrived(it.arrived.toSet()) }
            displayedReceipt = mark.first?.receipt.orEmpty()
            failed = null
        } catch (e: java.io.IOException) { failed = e }
    }
    val d = x.takeIf { p.state.conn != Conn.Removed }
    if (d == null) {
        val row = snap.rows.find { it.id == id }
        return Column(Modifier.fillMaxSize().padding(16.dp), Arrangement.spacedBy(10.dp)) {
            StaleNote(p)
            if (row != null) { Text(row.title, style = MaterialTheme.typography.titleLarge); PillView(row.status); if (row.note.isNotEmpty()) Text(row.note) }
            when {
                failed != null -> { Text(stringResource(errorText(failed!!))); SoftButton({ tries++ }) { Text(stringResource(R.string.retry)) } }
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
        scope.attempt(c, { busy = false; tries++ }) { after(p.link.command(cmd, mapOf("id" to JsonPrimitive(id), *args))) }
    }
    fun act(a: ActionView) {
        // What this screen showed when it was pressed; the computer refuses when it stands otherwise by now.
        val seen = d.stand[a.id].orEmpty().let { if (it.isEmpty()) emptyArray() else arrayOf<Pair<String, JsonElement>>("seen" to JsonPrimitive(it)) }
        if (a.id == "pause") run("pause", *seen) else run("act", "action" to JsonPrimitive(a.id), *seen)
    }

    val team = d.sections.filter { it.id in TEAM || it.id == "team-stage" }.sortedBy { it.id != "team-stage" }
    val reviews = d.sections.filter { it.inReview() }
    val ko = c.resources.configuration.locales[0].language == "ko"
    var change by remember(place) { mutableStateOf<Instruction?>(null) }
    val canSend = full && !sending.busy && !busy && failed == null && d.instructionModes.isNotEmpty()
    fun sendAction(action: Instruction, words: String = "") {
        if (!canSend) return
        val request = sending.begin(words, emptyList(), action) ?: return
        var sent = false
        scope.attempt(c, { sending.finish(sent); tries++ }) {
            try {
                p.link.command("instruct", mapOf("id" to JsonPrimitive(id), "text" to JsonPrimitive(words),
                    "requestId" to JsonPrimitive(request), "options" to action.options()))
            } catch (error: app.drift.workspace.link.LinkError) {
                if (error.renew) sending.renew()
                if (action.target == null || error.code != "not_ready") throw error
                change = null
                say(if (ko) "대기열이 변경되었습니다. 현재 항목을 다시 확인하세요." else "Queue changed. Check the latest entry.")
                return@attempt
            }
            sent = true
            change = null
        }
    }
    change?.let { action ->
        val target = requireNotNull(action.target)
        val editing = action.mode == "edit"
        var text by remember(action) { mutableStateOf(target.text) }
        val label = if (editing) (if (ko) "대기 지시 수정" else "Edit queued instruction")
                    else (if (ko) "대기 지시 취소" else "Cancel queued instruction")
        AlertDialog({ if (!sending.busy) change = null }, title = { Text(label) }, text = {
            if (editing) OutlinedTextField(text, { text = it }, readOnly = sending.busy, maxLines = 6)
            else Text(target.text)
        }, confirmButton = {
            TextButton({ sendAction(action, if (editing) text.trim() else "") },
                enabled = canSend && (!editing || text.isNotBlank())) { Text(label) }
        }, dismissButton = { TextButton({ change = null }, enabled = !sending.busy) { Text(stringResource(R.string.cancel)) } })
    }
    // The shape the list gives this task; a part of a task has none of its own.
    val tabs = listOf("chat", "team", "qa", "info")
    var chosen by rememberSaveable(p.pc.id, id) { mutableStateOf("chat") }
    val tab = chosen.takeIf { it in tabs } ?: "chat"
    var naming by remember { mutableStateOf(false) }
    // One AI is looked at over the page it was picked on; back closes it, and the place stays.
    var peek by rememberSaveable(p.pc.id, id) { mutableStateOf("") }
    val look: (String) -> Unit = { if (it == id) peek = "" else peek = it }
    // Read again with everything an AI of it does: the row's `pulse` moves then. Nothing is asked for in between.
    var flow by remember(place, d.reviewStart) { mutableStateOf(seenFlow[place].takeIf { d.reviewStart == 0L }) }
    LaunchedEffect(box.settled) { if (box.settled > 0) tries++ }
    LaunchedEffect(p.pc.id, id, mark, p.state.conn, tab, tries, d.reviewStart) {
        if (tab != "chat" || p.state.conn != Conn.Online) return@LaunchedEffect
        if (flow != null) delay(600)
        val there = box.acceptedIds()
        try { flow = p.link.log(id).also { seenFlow[place] = it }; box.shown(there) } catch (_: java.io.IOException) { }
    }
    /** On its way back into the field it was written in. */
    var back by remember(place) { mutableStateOf<Outgoing?>(null) }
    var unsure by remember(place) { mutableStateOf<Outgoing?>(null) }
    fun takeBack(o: Outgoing) { if (o.unsure) unsure = o else box.take(o.id)?.let { back = it } }
    val again = d.actions.find { it.id == d.review?.action }
    val now: @Composable () -> Unit = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (d.instructionState.isNotEmpty()) Hint(d.instructionState)
            d.activeFollowUp?.let { active ->
                Panel { Hint(if (ko) "실행 중 · 첨부 ${active.attachments}" else "Active · Files ${active.attachments}"); Text(active.text) }
            }
            if (d.followUps.isNotEmpty()) Panel {
                Fold((if (ko) "대기 지시" else "Queued instructions") + " · " + d.followUps.size, true, place) {
                    for ((index, item) in d.followUps.withIndex()) {
                        Text("${index + 1}. ${item.text}")
                        if (item.attachments > 0) Hint(if (ko) "첨부 ${item.attachments}개 유지" else "${item.attachments} files retained")
                        if (p.pc.level == "full" && d.instructionModes.isNotEmpty()) {
                            if (!item.editable) Hint(if (ko) "가려진 내용은 컴퓨터에서 수정하세요." else "Edit hidden details on the computer.")
                            Row {
                                if (item.editable) TextButton({ change = Instruction("edit", item) }, enabled = canSend) { Text(if (ko) "수정" else "Edit") }
                                TextButton({ change = Instruction("cancel", item) }, enabled = canSend) { Text(if (ko) "지시 취소" else "Cancel instruction") }
                            }
                        }
                    }
                }
            }
            val receipt = displayedReceipt
            if (root == id && receipt.isNotEmpty() && p.pc.level != "view") {
                TextButton({ run("seen", "receipt" to JsonPrimitive(receipt)) }, enabled = online && !busy && failed == null) {
                    Text(stringResource(R.string.mark_task_seen))
                }
            }
            if (d.retryConditions.isNotEmpty() && full) {
                SoftButton({
                    val request = sending.begin(d.retryConditions, emptyList()) ?: return@SoftButton
                    var sent = false
                    scope.attempt(c, { sending.finish(sent) }) {
                        try { p.link.command("instruct", mapOf("id" to JsonPrimitive(id), "text" to JsonPrimitive(d.retryConditions), "requestId" to JsonPrimitive(request))) }
                        catch (error: app.drift.workspace.link.LinkError) { if (error.renew) sending.renew(); throw error }
                        sent = true
                        tries++
                    }
                }, enabled = !busy && !sending.busy && failed == null) {
                    Text(stringResource(if (sending.busy) R.string.sending else R.string.retry_unverified))
                }
            }
            // Each AI at work by itself, and its own record behind it.
            if (d.crew.isNotEmpty()) Panel {
                Hint(stringResource(R.string.now))
                for (b in d.crew) Row(Modifier.fillMaxWidth().clickable { open("log/${p.pc.id}/${b.id}") }.heightIn(min = 48.dp).padding(vertical = 4.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(b.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        if (b.sub.isNotEmpty()) Text(b.sub, color = toneColor("work"), style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    }
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, stringResource(R.string.conversation), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            else if (d.live.isNotEmpty() || d.plan.isNotEmpty()) Surface({ open("log/${p.pc.id}/$id") }, Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainer) {
                Column(Modifier.padding(12.dp), Arrangement.spacedBy(3.dp)) {
                    Hint(listOf(stringResource(R.string.now), d.plan).filter { it.isNotEmpty() }.joinToString(" · "))
                    if (d.live.isNotEmpty()) Text(d.live, color = toneColor("work"), style = MaterialTheme.typography.bodyMedium, maxLines = 4, overflow = TextOverflow.Ellipsis)
                }
            }
            d.wait?.let { w ->
                Panel {
                    Text(w.line, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                    for (b in w.by) Row(Modifier.fillMaxWidth().clickable { open("task/${p.pc.id}/${b.id}") }.heightIn(min = 44.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) { Text(b.title, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis); Hint(b.sub) }
                        PillView(b.pill)
                    }
                    for (a in d.actions.filter { it.id in STARTS }) Column {
                        val may = !busy && full
                        val go = { if (a.confirm.isEmpty()) act(a) else ask = a }
                        if (a.tone == "primary") MainButton(go, Modifier.fillMaxWidth(), enabled = may) { Text(a.label) } else SoftButton(go, Modifier.heightIn(min = 48.dp), enabled = may) { Text(a.label) }
                        if (a.hint.isNotEmpty()) Hint(a.hint)
                    }
                    if (w.hint.isNotEmpty()) Hint(w.hint)
                }
            }
            // The card above says it better, together with what is wrong.
            if (d.need.isNotEmpty() && d.need != d.status.text && !(again != null && d.review?.action == "resume")) Text(d.need, color = if (d.status.tone == "need") toneColor("need") else MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
            // What goes on with it takes the whole width; the rest stands below.
            val acts = d.actions.filter { (d.wait == null || it.id !in STARTS) && (it != again) && (tab != "chat" || it.tone == "primary" || it.id == "pause") }
            for (a in acts.filter { it.tone == "primary" }) MainButton({ if (a.confirm.isEmpty()) act(a) else ask = a }, Modifier.fillMaxWidth(), enabled = !busy && full) { Text(a.label) }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (a in acts.filter { it.tone != "primary" }) {
                    val may = !busy && online && (p.pc.level == "full" || (p.pc.level == "answer" && a.id == "pause"))
                    val go = { if (a.confirm.isEmpty()) act(a) else ask = a }
                    LineButton(go, enabled = may) { Text(a.label, color = if (a.tone == "danger" && may) MaterialTheme.colorScheme.error else Color.Unspecified) }
                }
                if (tab != "chat" && d.handoff.isNotEmpty()) Picker(stringResource(R.string.handoff), d.handoff.map { it.id to it.label }, enabled = full && !busy) { run("handoff", "profileId" to JsonPrimitive(it)) }
            }
        }
    }
    val reviewCard: @Composable () -> Unit = {
        if (d.review != null && again != null) Panel {
            if (d.review.title.isNotEmpty()) Text(d.review.title, style = MaterialTheme.typography.titleSmall)
            for (k in d.review.defects) Text(k, color = toneColor("bad"), style = MaterialTheme.typography.bodyMedium)
            Text(d.review.line, style = MaterialTheme.typography.bodyMedium)
            MainButton({ act(again) }, Modifier.fillMaxWidth(), enabled = full && !busy) { Text(d.review.act) }
        }
    }
    val sections: @Composable (Section) -> Unit = { s ->
        Panel {
            Fold(s.title, s.open, "$place-${s.id}") {
                Blocks(s.blocks, p.link, scope, { if (s.id in TEAM) look(it) else open("task/${p.pc.id}/$it") }, { b -> run("propose", "proposalId" to JsonPrimitive(b.id)) { r -> (r["id"] as? JsonPrimitive)?.content?.let { open("task/${p.pc.id}/$it") } } }, { sharing = it }, if (full) "full" else "view") { open("report/${p.pc.id}/$it") }
                if (s.id == "checks" && d.review != null && again != null) MainButton({ act(again) }, Modifier.fillMaxWidth(), enabled = full && !busy) { Text(d.review.act) }
            }
        }
    }

    val tight = cramped()
    // The one question of the chat is answered in the bar: one place to write, not two.
    val asked = d.decisions.singleOrNull()?.takeIf { it.kind == "question" && d.say.isNotEmpty() && p.pc.level == "full" }
    Column(Modifier.fillMaxSize()) {
        if (!tight) Column(Modifier.padding(horizontal = 16.dp), Arrangement.spacedBy(4.dp)) {
            StaleNote(p)
            d.parent?.let { TextButton({ open("task/${p.pc.id}/${it.id}") }, contentPadding = PaddingValues(0.dp)) { Text("↑ ${it.title}", maxLines = 1, overflow = TextOverflow.Ellipsis) } }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                PillView(d.status)
                val worked = d.workedMs + if (online && d.workingSince > 0) System.currentTimeMillis() - d.workingSince else 0
                Hint(listOf(d.who, d.session, if (worked >= 60_000) minutes(worked) else "").filter { it.isNotEmpty() }.joinToString(" · "), Modifier.weight(1f), lines = 1)
                if (d.modes.isNotEmpty()) IconButton({ naming = true }, enabled = full) { Icon(Icons.Default.Edit, stringResource(R.string.rename), Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
        }
        if (!tight) TextTabs(tabs.map { k -> k to when (k) { "chat" -> stringResource(R.string.tab_chat); "team" -> stringResource(R.string.tab_together); "qa" -> stringResource(R.string.tab_review); else -> stringResource(R.string.tab_info) } }, tab) { chosen = it }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        when (tab) {
            // The latest stands at the bottom, where the answer is written.
            "chat" -> Box(Modifier.weight(1f).fillMaxWidth()) {
              val at = rememberLazyListState()
              LazyColumn(Modifier.fillMaxSize(), at, reverseLayout = true, contentPadding = PaddingValues(16.dp, 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                item("now") { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { reviewCard(); now() } }
                items(box.items.asReversed(), { "o-${it.id}" }) { Unsent(it, box, if (d.say.isNotEmpty() && p.pc.level == "full") ::takeBack else null) }
                items(d.decisions.reversed(), { "d-${it.id}" }) { DecisionCard(p, it, below = it === asked, openTask = null) }
                val chat = flow?.chat
                if (flow == null) item("loading") { if (online) Loading() }
                else if (chat == null) items(flow!!.lines) { FlowLine(id, it) }
                else items(chat.reversed(), { it.key }) { ChatLine(id, it) }
              }
              val away by remember { derivedStateOf { at.firstVisibleItemIndex > 1 } }
              if (away) SmallFloatingActionButton({ scope.launch { at.animateScrollToItem(0) } }, Modifier.align(Alignment.BottomEnd).padding(12.dp)) { Icon(Icons.Default.KeyboardArrowDown, stringResource(R.string.to_latest)) }
            }
            else -> LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = key(tab) { rememberLazyListState() }, contentPadding = PaddingValues(16.dp, 8.dp, 16.dp, 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (tab == "info") item("now") { now() }
                if (tab == "info") item("links") {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SoftButton({ open("log/${p.pc.id}/$id") }) { Text(stringResource(R.string.conversation)) }
                        if (d.git || d.log) SoftButton({ open("changes/${p.pc.id}/$id") }) { Text(stringResource(R.string.changes)) }
                        if (d.preview) SoftButton({ open("preview/${p.pc.id}/$root") }, enabled = full) { Text(stringResource(R.string.preview)) }
                        // An older computer sends no options and has no notes for phones either.
                        snap.rows.find { it.id == root }?.folder?.takeIf { it.isNotEmpty() && snap.options.isNotEmpty() }?.let { f -> SoftButton({ open("notes/${p.pc.id}/${Uri.encode(f)}") }) { Text(stringResource(R.string.notes)) } }
                    }
                }
                // States and messages stand in the conversation; the report does, too.
                if (tab == "team" && team.isEmpty()) item { Hint(if (ko) "표시할 협업 기록 없음" else "No teamwork recorded") }
                if (tab == "qa" && reviews.isEmpty()) item { Hint(if (ko) "표시할 검수 기록 없음" else "No review recorded") }
                items(when (tab) {
                    "team" -> team
                    "qa" -> reviews
                    else -> d.sections.filter { it !in team && !it.inReview() && it.id != "activity" }
                }, { "s-${it.id}" }) { sections(it) }
            }
        }
        val choices = d.timingChoices()
        val selection = choices.find { it.id == sending.mode } ?: choices.firstOrNull()
        val action = Instruction(if (sending.mode == "after" && d.instructionModes.any { it.id == "after" }) "after" else selection?.id ?: "auto")
        LaunchedEffect(d.instructionReview) {
            if (d.instructionReview == false && sending.mode == "now") sending.mode = "auto"
        }
        val mode: (@Composable () -> Unit)? = if (!full) null else ({
            Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
                if (selection != null && choices.size > 1) {
                    val timing = if (ko) "적용 시점" else "Apply"
                    Picker("$timing · ${selection.label}", choices.map { it.id to it.label }, enabled = canSend) { sending.mode = it }
                }
                if (d.modes.isNotEmpty()) Picker(d.modes.find { it.id == d.mode }?.label.orEmpty(), d.modes.filter { it.id.isNotEmpty() }.map { it.id to it.label }, enabled = !busy && !sending.busy) { run("edit", "mode" to JsonPrimitive(it)) }
            }
        })
        if (d.say.isNotEmpty() && p.pc.level == "full") {
            // Beside the conversation nothing else shows that something did not get there.
            if (tab != "chat") for (o in box.items.filter { it.state == SendState.Failed }) Box(Modifier.padding(horizontal = 12.dp)) { Unsent(o, box, ::takeBack) }
            SayBar("say/${p.pc.id}/$id", d.say, online, above = mode, box = box, back = back, taken = { back = null }, action = action) { _, _, _ -> }
        }
    }
    if (naming) {
        var title by rememberSaveable { mutableStateOf(d.title) }
        AlertDialog({ naming = false }, title = { Text(stringResource(R.string.rename)) }, text = { OutlinedTextField(title, { title = it.take(200) }, Modifier.fillMaxWidth()) },
            confirmButton = { TextButton({ naming = false; run("edit", "title" to JsonPrimitive(title.trim())) }, enabled = title.isNotBlank()) { Text(stringResource(R.string.save)) } }, dismissButton = { TextButton({ naming = false }) { Text(stringResource(R.string.cancel)) } })
    }
    if (peek.isNotEmpty()) PeekSheet(p, peek, snap.rows.find { it.id == root }?.let { listOf(it.updatedAt, it.pulse).hashCode().toLong() } ?: 0, { peek = "" }, look) { val to = peek; peek = ""; open("task/${p.pc.id}/$to") }
    unsure?.let { o -> Confirm(stringResource(R.string.send_back), stringResource(R.string.send_back_unsure), stringResource(R.string.send_back), false, { unsure = null }) { box.take(o.id)?.let { back = it } } }
    ask?.let { a -> Confirm(a.label, a.confirm, a.label, a.tone == "danger", { ask = null }) { act(a) } }
    sharing?.let { b -> ShareDialog(b, { sharing = null }) { text, files -> run("share", "text" to JsonPrimitive(text), "files" to JsonArray(files.map(::JsonPrimitive))) } }
}

/** One AI of a task, over the page: how it stands, what it was given and handed in, and what went between it and the others. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PeekSheet(p: PcView, id: String, mark: Long, close: () -> Unit, look: (String) -> Unit, whole: () -> Unit) {
    val scope = rememberCoroutineScope()
    val place = "task/${p.pc.id}/$id"
    var x by remember(id) { mutableStateOf(seen[place]) }
    var failed by remember(id) { mutableStateOf<Throwable?>(null) }
    LaunchedEffect(id, mark, p.state.conn) { if (p.state.conn == Conn.Online) try { x = p.link.task(id).also { seen[place] = it; titles[place] = it.title }; failed = null } catch (e: java.io.IOException) { failed = e } }
    ModalBottomSheet(close) {
        val d = x.takeIf { p.state.conn != Conn.Removed }
        LazyColumn(Modifier.fillMaxWidth(), key(id) { rememberLazyListState() }, contentPadding = PaddingValues(16.dp, 0.dp, 16.dp, 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (d == null) { item { failed?.let { Text(stringResource(errorText(it))) } ?: if (p.state.conn == Conn.Online) Loading() else Hint(stringResource(R.string.needs_connection)) }; return@LazyColumn }
            item("head") {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(d.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) { PillView(d.status); Hint(listOf(d.who, d.session).filter { it.isNotEmpty() }.joinToString(" · "), Modifier.weight(1f), lines = 1) }
                    if (d.live.isNotEmpty()) Text(d.live, color = toneColor("work"), style = MaterialTheme.typography.bodyMedium)
                    d.wait?.let { Text(it.line, style = MaterialTheme.typography.bodyMedium) }
                    if ((d.need.isNotEmpty() && d.need != d.status.text) || d.decisions.isNotEmpty()) Text(d.need.ifEmpty { d.decisions.first().line }, color = toneColor("need"), style = MaterialTheme.typography.bodyMedium)
                    LineButton(whole) { Text(stringResource(R.string.open_whole)) }
                }
            }
            items(d.sections.filter { it.id in PEEK || it.id.startsWith("qa-") }, { "k-$id-${it.id}" }) { s -> Panel { Fold(s.title, s.open, "peek-$id-${s.id}") { Blocks(s.blocks, p.link, scope, look) } } }
        }
    }
}
private val PEEK = setOf("stand", "result", "qa", "goal", "moves", "questions")

/** What belongs to working together: who does what, what went between them, and the reviews. */
private val TEAM = setOf("team", "collab", "qa")
private fun Section.inReview() = id == "checks" || id.startsWith("qa-") || id == "automatic" || id == "recheck-pending"

/** Sent here, and not in the conversation yet. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Unsent(x: Outgoing, box: OutgoingBox, /** Null where nothing can be written: there it would have no place to go. */ back: ((Outgoing) -> Unit)?) = Column(Modifier.fillMaxWidth().padding(start = 40.dp), horizontalAlignment = Alignment.End) {
    val failed = x.state == SendState.Failed
    Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = if (failed) 1f else 0.6f), border = if (failed) BorderStroke(1.dp, MaterialTheme.colorScheme.error) else null) {
        Column(Modifier.padding(14.dp, 10.dp)) { if (x.text.isNotBlank()) Markdown(x.text); for (f in x.files) Hint(File(f).name) }
    }
    val state = stringResource(when (x.state) { SendState.Waiting -> R.string.send_waiting; SendState.Sending -> R.string.sending; SendState.Accepted -> R.string.send_accepted; SendState.Failed -> R.string.send_failed })
    Text(listOf(state, x.error).filter { it.isNotEmpty() }.joinToString(" · "), color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    if (failed || x.state == SendState.Waiting) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (failed && !x.over) LineButton({ box.retry(x.id) }) { Text(stringResource(if (x.renew) R.string.send_as_new else R.string.retry)) }
        if (back != null) LineButton({ back(x) }) { Text(stringResource(R.string.send_back)) }
    }
}

/** One piece of the conversation. Text is selected with a long press; the button takes all of it. */
@Composable
private fun ChatLine(id: String, x: ChatItem) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    when (x.k) {
        "user" -> Column(Modifier.fillMaxWidth().padding(start = 40.dp), horizontalAlignment = Alignment.End) {
            Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.secondaryContainer) { Column(Modifier.padding(14.dp, 10.dp)) { Markdown(x.text) } }
            Row(verticalAlignment = Alignment.CenterVertically) { CopyButton(x.text); Hint(clock(x.at)) }
        }
        "ai" -> Column(Modifier.fillMaxWidth()) { Markdown(x.text); Row(verticalAlignment = Alignment.CenterVertically) { CopyButton(x.text, Modifier.offset(x = (-10).dp)); Hint(clock(x.at)) } }
        "report" -> if (x.tone == "earlier") Fold("${x.title} · ${clock(x.at)}", false, "$id-${x.key}", small = true) { Markdown(x.text); CopyButton(x.copy, label = R.string.copy_report) }
        else Panel {
            Row(verticalAlignment = Alignment.CenterVertically) { Text(x.title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, color = if (x.tone.isEmpty()) Color.Unspecified else toneColor(x.tone)); Hint(clock(x.at)) }
            Markdown(x.text)
            CopyButton(x.copy, label = R.string.copy_report)
        }
        "steps" -> Fold(x.title, false, "$id-${x.key}", small = true) { for (r in x.rows) Text(r.title, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = if (r.state == "fail") toneColor("bad") else quiet) }
        "move" -> Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainer) {
            Column(Modifier.padding(12.dp, 4.dp)) {
                val title = "${x.title} · ${clock(x.at)}"
                if (x.text.isEmpty()) Text(title, Modifier.padding(vertical = 8.dp), style = MaterialTheme.typography.bodyMedium)
                else Fold(title, x.text.length < 160, "$id-${x.key}", small = true) { Markdown(x.text) }
            }
        }
        else -> Text(x.text, style = MaterialTheme.typography.bodySmall, color = if (x.tone.isEmpty()) quiet else toneColor(x.tone))
    }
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
        LineButton({ open = true }, enabled = enabled) { Text("$label ▾", maxLines = 1, overflow = TextOverflow.Ellipsis) }
        DropdownMenu(open, { open = false }) { for ((id, text) in items) DropdownMenuItem({ Column { Text(text.substringBefore('\n')); if ('\n' in text) Text(text.substringAfter('\n'), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.StartEllipsis) } }, { open = false; pick(id) }) }
    }
}

/** The text stays until it has arrived. */
@Composable
fun SayBar(key: String, hint: String, online: Boolean, attach: Boolean = true, above: (@Composable () -> Unit)? = null, /** With it the field is free again at once. */ box: OutgoingBox? = null, back: Outgoing? = null, taken: () -> Unit = {}, action: Instruction = Instruction(), send: suspend (String, List<File>, String) -> Unit) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by rememberSaveable(key) { mutableStateOf(unsent[key]?.first.orEmpty()) }
    var files by remember(key) { mutableStateOf(unsent[key]?.second.orEmpty()) }
    if (key.startsWith("say/")) KeepUnsent(key) { text to files }
    val sending = remember(key) { InstructionSend() }
    LaunchedEffect(back) {
        if (back == null) return@LaunchedEffect
        text = listOf(back.text, text).filter { it.isNotBlank() }.joinToString("\n\n")
        files = back.files.map(::File) + files
        taken()
    }
    // One line until it is written in; then as high as the text, up to a part of the screen, so that what it is about stays in view.
    var used by remember(key) { mutableStateOf(false) }
    val most = (LocalConfiguration.current.screenHeightDp * 0.3f).coerceIn(110f, 300f).dp
    val tight = cramped()
    // On its side the screen has room for the talk or for a tall field. While nothing is written, the talk gets it.
    val low = LocalConfiguration.current.screenHeightDp < 480 && !used && files.isEmpty()
    val open = !tight && !low && (used || text.isNotEmpty() || files.isNotEmpty())
    // A send may finish after the user left and reopened this screen.
    var observed by remember(sending) { mutableIntStateOf(sending.delivered) }
    LaunchedEffect(sending.delivered) {
        if (observed != sending.delivered) {
            observed = sending.delivered
            text = ""
            files = emptyList()
            used = false
        }
    }
    fun submit() {
        if (!online) return
        val words = text.trim()
        val extra = files
        if (box != null) {
            if (!box.add(words, extra, action.mode)) return
            unsent.remove(key)
            text = ""
            files = emptyList()
            return
        }
        val request = sending.begin(words, extra, action) ?: return
        var sent = false
        scope.attempt(c, {
            sending.finish(sent, clearComposer = true)
            observed = sending.delivered
        }) {
            withContext(NonCancellable) {
                try { send(words, extra, request) } catch (e: app.drift.workspace.link.LinkError) { if (e.renew) sending.renew(); throw e }
                sent = true
                unsent.remove(key)
                text = ""
                files = emptyList()
                used = false
            }
        }
    }
    val clip: @Composable () -> Unit = {
        if (attach && !sending.busy) AttachButton { uris: List<Uri> -> scope.attempt(c) {
            val added = takeIn(c, uris)
            if (!sending.busy) files = files + added
        } }
    }
    val go: @Composable () -> Unit = {
        if (sending.busy) Text(stringResource(R.string.sending), Modifier.padding(12.dp), style = MaterialTheme.typography.bodySmall)
        else FilledIconButton(::submit, Modifier.size(44.dp), online && (text.isNotBlank() || files.isNotEmpty()), MaterialTheme.shapes.medium, IconButtonDefaults.filledIconButtonColors(containerColor = AccentFill, contentColor = Color.White)) { Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.send), Modifier.size(20.dp)) }
    }
    Column(Modifier.fillMaxWidth().imePadding().navigationBarsPadding().padding(12.dp, 6.dp, 12.dp, 8.dp)) {
        Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surfaceContainer, border = BorderStroke(1.dp, if (used) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant)) {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (!open) clip()
                    // Enter is a new line here: sending has its own button. A keyboard that is plugged in also sends with Ctrl+Enter.
                    TextField(text, { if (!sending.busy) text = it },
                        Modifier.weight(1f).heightIn(max = if (low) 56.dp else if (used && !tight) most else 96.dp).onFocusChanged { used = it.isFocused }.onPreviewKeyEvent {
                            if (!it.isCtrlPressed || (it.key != Key.Enter && it.key != Key.NumPadEnter)) false
                            else {
                                if (it.type == KeyEventType.KeyDown && it.nativeKeyEvent.repeatCount == 0) submit()
                                true
                            }
                        },
                        readOnly = sending.busy, singleLine = low, minLines = if (used && !tight) 3 else 1, colors = bare(), textStyle = MaterialTheme.typography.bodyLarge,
                        placeholder = { Text(if (online) hint else stringResource(R.string.needs_connection), maxLines = 1, overflow = TextOverflow.Ellipsis) })
                    if (low && '\n' in text) Hint(stringResource(R.string.lines_n, text.count { it == '\n' } + 1), Modifier.padding(end = 8.dp))
                    if (!open) Box(Modifier.padding(end = 6.dp)) { go() }
                }
                if (open) Column(Modifier.padding(4.dp, 0.dp, 6.dp, 6.dp)) {
                    // Cut between two lines nothing shows that there is more.
                    val lines = text.count { it == '\n' } + 1
                    if (!used && lines > 3) Hint(stringResource(R.string.lines_n, lines), Modifier.padding(horizontal = 12.dp))
                    FileChips(files) { if (!sending.busy) files = files - it }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        clip()
                        if (!sending.busy) MicButton { if (!sending.busy) text = joinText(text, it) }
                        Box(Modifier.weight(1f).padding(horizontal = 4.dp)) { above?.invoke() }
                        go()
                    }
                }
            }
        }
    }
}

/** What happened in a task, newest first: the AI's words, what it ran and changed, and what went between AIs. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LogScreen(p: PcView, id: String) {
    var flow by remember(id) { mutableStateOf<Flow?>(null) }
    var failed by remember { mutableStateOf<Throwable?>(null) }
    var only by rememberSaveable(id) { mutableStateOf("") }
    // It grows between the task's own events; while it is on screen it is read along.
    LaunchedEffect(p.pc.id, id, p.state.conn) {
        while (p.state.conn == Conn.Online) {
            try { flow = p.link.log(id); failed = null } catch (e: java.io.IOException) { failed = e }
            delay(4000)
        }
    }
    val f = flow
    val lines = f?.lines.orEmpty().filter { only.isEmpty() || it.kind == only }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 32.dp)) {
        item("head") {
            Column(Modifier.padding(bottom = 6.dp), Arrangement.spacedBy(8.dp)) {
                StaleNote(p)
                if (f == null) failed?.let { Text(stringResource(errorText(it))) } ?: Loading()
                else {
                    if (f.now.isNotEmpty()) Panel { Hint(listOf(stringResource(R.string.now), if (f.at > 0) clock(f.at) else "").filter { it.isNotEmpty() }.joinToString(" · ")); Text(f.now, color = toneColor("work"), style = MaterialTheme.typography.bodyMedium) }
                    if (f.plan.isNotEmpty()) Panel {
                        Fold(stringResource(R.string.plan_n, f.plan.count { it.state == "done" }, f.plan.size), true, "$id-plan") {
                            for (x in f.plan) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(when (x.state) { "done" -> "✓"; "doing" -> "●"; else -> "○" }, color = toneColor(when (x.state) { "done" -> "ok"; "doing" -> "work"; else -> "rest" }), style = MaterialTheme.typography.bodyMedium)
                                Text(x.text, style = MaterialTheme.typography.bodyMedium, fontWeight = if (x.state == "doing") FontWeight.SemiBold else null, color = if (x.state == "done") MaterialTheme.colorScheme.onSurfaceVariant else Color.Unspecified)
                            }
                        }
                    }
                    if (f.note.isNotEmpty()) Hint(f.note)
                    Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                        for ((k, label) in listOf("" to R.string.flow_all, "say" to R.string.flow_say, "do" to R.string.flow_do, "team" to R.string.flow_team)) FilterChip(only == k, { only = k }, { Text(stringResource(label)) })
                    }
                    if (lines.isEmpty() && f.note.isEmpty()) Hint(stringResource(R.string.flow_none))
                }
            }
        }
        items(lines) { FlowLine(id, it) }
    }
}

@Composable
private fun FlowLine(id: String, x: FlowItem) {
    var shown by rememberSaveable("$id-${x.key}") { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().then(if (x.body.isEmpty()) Modifier else Modifier.clickable { shown = !shown }).padding(vertical = 9.dp), Arrangement.spacedBy(3.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Hint(listOf(if (x.at > 0) clock(x.at) else "", stringResource(when (x.kind) { "do" -> R.string.flow_do; "team" -> R.string.flow_team; else -> R.string.flow_say }), x.who).filter { it.isNotEmpty() }.joinToString(" · "), Modifier.weight(1f))
            if (x.state == "fail") PillView(Pill(stringResource(R.string.flow_failed), "bad")) else if (x.state == "run") PillView(Pill(stringResource(R.string.flow_running), "work")) else if (x.ms >= 1000) Hint(DateUtils.formatElapsedTime(x.ms / 1000))
            if (x.body.isNotEmpty()) Icon(if (shown) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown, stringResource(if (shown) R.string.collapse else R.string.expand), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(x.title, style = if (x.kind == "do") MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium, fontFamily = if (x.kind == "do") FontFamily.Monospace else null, maxLines = if (shown) Int.MAX_VALUE else 4, overflow = TextOverflow.Ellipsis)
        if (shown) { if (x.md) Markdown(x.body) else if (x.diff) DiffLines(x.body.lines()) else Code(x.body, wrap = true) }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
}

@Composable
private fun DiffLines(lines: List<String>) = Column(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
    for (l in lines) {
        val tone = when { l.startsWith("+") -> toneColor("ok"); l.startsWith("-") -> toneColor("bad"); else -> null }
        Text(l.ifEmpty { " " }, Modifier.background(tone?.copy(alpha = 0.12f) ?: Color.Transparent).padding(horizontal = 6.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = if (l.startsWith("@@")) MaterialTheme.colorScheme.primary else Color.Unspecified, softWrap = false)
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
    // While an AI works, files go on changing; the list is read along, and once more when it ends.
    val row = p.state.snapshot.rows.find { id == it.id || id.startsWith("${it.id}.") }
    val busy = row != null && !row.finished
    var read by remember(id) { mutableIntStateOf(0) }
    LaunchedEffect(p.pc.id, id, p.state.conn, busy, row?.updatedAt) {
        while (p.state.conn == Conn.Online) {
            try { changes = p.link.changes(id); failed = null; read++ } catch (e: java.io.IOException) { failed = e }
            if (!busy) break
            delay(10_000)
        }
    }
    LaunchedEffect(file) { diff = null }
    // The same number of lines may be other lines, so an open file is read with every look at the list.
    LaunchedEffect(file, read, p.state.conn) { if (file.isNotEmpty() && p.state.conn == Conn.Online) scope.attempt(c) { diff = p.link.diff(id, file) } }
    val x = changes
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 32.dp)) {
        item { StaleNote(p); if (x == null) failed?.let { Text(stringResource(errorText(it))) } ?: Loading() else if (!x.repo) Hint(x.note.ifEmpty { stringResource(R.string.no_git) }) else { Hint(if (x.note.isEmpty()) stringResource(R.string.changes_sub, x.branch) else listOf(x.note, x.branch).filter { it.isNotEmpty() }.joinToString(" · ")); if (x.files.isEmpty() && x.note.isEmpty()) Hint(stringResource(R.string.no_changes)) } }
        items(x?.files.orEmpty(), { it.path }) { f ->
            Column {
                Row(Modifier.fillMaxWidth().clickable { file = if (file == f.path) "" else f.path }.padding(vertical = 11.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    Text(f.status, color = toneColor(if (f.status == "D") "bad" else if (f.status in "UA") "ok" else "need"), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                    Text(f.path, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.StartEllipsis)
                    if (f.add > 0) Text("+${f.add}", color = toneColor("ok"), style = MaterialTheme.typography.labelMedium)
                    if (f.del > 0) Text("−${f.del}", color = toneColor("bad"), style = MaterialTheme.typography.labelMedium)
                    (file == f.path).let { Icon(if (it) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown, stringResource(if (it) R.string.collapse else R.string.expand), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
                if (file == f.path) { if (f.note.isNotEmpty()) Hint(f.note, Modifier.padding(bottom = 8.dp)); diff?.let { if (it.note.isEmpty()) DiffView(it) else Hint(it.note, Modifier.padding(bottom = 10.dp)) } ?: Loading() }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
    }
}

@Composable
private fun DiffView(d: Diff) {
    val lines = remember(d) { d.diff.lines().dropWhile { !it.startsWith("@@") }.filter { !it.startsWith("diff --git ") && !it.startsWith("index ") && !it.startsWith("--- ") && !it.startsWith("+++ ") } }
    if (lines.isEmpty()) return Hint(stringResource(R.string.no_text_diff), Modifier.padding(bottom = 10.dp))
    Column(Modifier.fillMaxWidth().padding(bottom = 10.dp)) {
        DiffLines(lines.take(1500))
        if (d.truncated || lines.size > 1500) Hint(stringResource(R.string.diff_cut))
    }
}
