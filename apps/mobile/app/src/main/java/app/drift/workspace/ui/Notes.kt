package app.drift.workspace.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.unit.dp
import app.drift.workspace.PcView
import app.drift.workspace.R
import app.drift.workspace.link.Conn
import app.drift.workspace.link.Note
import app.drift.workspace.link.Notes
import app.drift.workspace.link.json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement

/** What later tasks are told about a project. The same notes as on the computer, which keeps them. */
@Composable
fun NotesScreen(p: PcView, folder: String) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    var notes by remember(folder) { mutableStateOf<Notes?>(null) }
    var failed by remember { mutableStateOf<Throwable?>(null) }
    var busy by remember { mutableStateOf(false) }
    var text by rememberSaveable(folder) { mutableStateOf("") }
    var kind by rememberSaveable(folder) { mutableStateOf("rule") }
    var gone by remember { mutableStateOf<Note?>(null) }
    LaunchedEffect(folder, p.state.conn) { if (p.state.conn == Conn.Online) try { notes = p.link.notes(folder); failed = null } catch (e: java.io.IOException) { failed = e } }
    val may = p.state.conn == Conn.Online && p.pc.level == "full" && !busy
    fun change(vararg args: Pair<String, JsonElement>, after: () -> Unit = {}) {
        busy = true
        scope.attempt(c, { busy = false }) { notes = json.decodeFromJsonElement<Notes>(p.link.command("memory", mapOf("folder" to JsonPrimitive(folder), *args))); after() }
    }
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 32.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item("head") { StaleNote(p); Hint(stringResource(R.string.notes_sub)) }
        val n = notes
        if (n == null) item("wait") { failed?.let { Text(stringResource(errorText(it))) } ?: if (p.state.conn == Conn.Online) Loading() else Hint(stringResource(R.string.needs_connection)) }
        else {
            if (p.pc.level == "full") item("add") {
                Panel {
                    OutlinedTextField(text, { text = it.take(400) }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.notes_add)) }, trailingIcon = { MicButton { text = joinText(text, it) } }, maxLines = 5)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Picker(n.kinds.find { it.id == kind }?.label.orEmpty(), n.kinds.map { it.id to it.label }, modifier = Modifier.weight(1f)) { kind = it }
                        Button({ change("text" to JsonPrimitive(text.trim()), "kind" to JsonPrimitive(kind)) { text = "" } }, enabled = may && text.isNotBlank()) { Text(stringResource(R.string.add)) }
                    }
                }
            }
            if (n.notes.isEmpty()) item("none") { Hint(stringResource(R.string.notes_none)) }
            items(n.notes, { it.id }) { x ->
                Panel {
                    Text(x.text, style = MaterialTheme.typography.bodyMedium)
                    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
                        Hint(listOf(n.kinds.find { it.id == x.kind }?.label.orEmpty(), x.by).filter { it.isNotEmpty() }.joinToString(" · "), Modifier.weight(1f))
                        if (p.pc.level == "full") {
                            TextButton({ change("note" to JsonPrimitive(x.id), "pinned" to JsonPrimitive(!x.pinned)) }, enabled = may) { Text(stringResource(if (x.pinned) R.string.notes_unpin else R.string.notes_pin)) }
                            TextButton({ gone = x }, enabled = may) { Text(stringResource(R.string.delete)) }
                        }
                    }
                }
            }
        }
    }
    gone?.let { x -> Confirm(stringResource(R.string.notes_delete), x.text, stringResource(R.string.delete), true, { gone = null }) { change("note" to JsonPrimitive(x.id), "text" to JsonPrimitive("")) } }
}
