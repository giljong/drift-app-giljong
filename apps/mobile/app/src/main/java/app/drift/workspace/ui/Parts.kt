package app.drift.workspace.ui

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.text.selection.DisableSelection
import android.content.Intent
import android.graphics.BitmapFactory
import android.webkit.MimeTypeMap
import androidx.annotation.StringRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import app.drift.workspace.R
import app.drift.workspace.link.Block
import app.drift.workspace.link.FileItem
import app.drift.workspace.link.LinkError
import app.drift.workspace.link.PcLink
import app.drift.workspace.link.Pill
import app.drift.workspace.link.RowItem
import app.drift.workspace.link.sha256
import app.drift.workspace.team.TeamFailure
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import java.text.DateFormat
import java.util.Date

@StringRes
fun errorText(e: Throwable): Int = when (val code = (e as? LinkError)?.code ?: (e as? TeamFailure)?.code ?: "") {
    "offline" -> R.string.err_offline
    "changed" -> R.string.err_changed
    "request_confirm" -> if ((e as? LinkError)?.renew == true) R.string.err_request_renew else R.string.err_request_confirm
    "request_expired" -> R.string.err_request_expired
    "request_conflict" -> R.string.err_request_conflict
    "no_answer", "unknown_result" -> R.string.err_no_answer
    "gone" -> R.string.err_gone
    "level" -> R.string.err_level
    "unknown_device" -> R.string.err_removed
    "version", "outdated" -> R.string.err_version
    "refused" -> R.string.err_refused
    "expired" -> R.string.err_expired
    "code" -> R.string.err_code
    "too_many_tries" -> R.string.err_tries
    "no_folder" -> R.string.err_folder
    "no_preview" -> R.string.preview_ended
    "memory_full" -> R.string.err_memory_full
    "ai_signed_out" -> R.string.err_ai_signed_out
    "too_long" -> R.string.err_too_long
    "attachment_too_big", "too_large" -> R.string.err_too_big
    "attachment_missing", "file" -> R.string.err_file
    "team_unknown" -> R.string.err_team_unknown
    "team_account" -> R.string.err_team_account
    "busy" -> R.string.err_busy
    "bad_address" -> R.string.err_address
    "not_drift" -> R.string.err_not_drift
    "server", "unavailable", "internal" -> R.string.err_server
    "bad_login" -> R.string.err_login
    "bad_invite" -> R.string.err_invite
    "email_taken" -> R.string.err_email
    "account_disabled" -> R.string.err_disabled
    "sso_failed" -> R.string.err_sso
    "timeout" -> R.string.err_timeout
    "signed_out" -> R.string.err_signed_out
    "conflict" -> R.string.err_conflict
    "not_found" -> R.string.err_not_found
    else -> if (code.isEmpty() && e is java.io.IOException) R.string.err_offline else R.string.err_other
}

/** Said at the bottom of the screen. Not a system toast: those are cut after two lines. */
val messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
fun say(text: String) { messages.tryEmit(text) }

/** Runs something that talks to a computer or server; what went wrong is said once, on screen. */
fun CoroutineScope.attempt(c: Context, done: () -> Unit = {}, work: suspend () -> Unit) = launch {
    try {
        work()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        say((e as? LinkError)?.said?.ifEmpty { null } ?: c.getString(errorText(e)))
    } finally {
        done()
    }
}

/** The time alone today, the day with it this year, and the year only when it is another one. */
fun clock(at: Long): String {
    val now = java.util.Calendar.getInstance()
    val then = java.util.Calendar.getInstance().apply { timeInMillis = at }
    val sameYear = now[java.util.Calendar.YEAR] == then[java.util.Calendar.YEAR]
    if (sameYear && now[java.util.Calendar.DAY_OF_YEAR] == then[java.util.Calendar.DAY_OF_YEAR]) return DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(at))
    val l = java.util.Locale.getDefault()
    return java.text.SimpleDateFormat(android.text.format.DateFormat.getBestDateTimePattern(l, if (sameYear) "Mdjm" else "yMdjm"), l).format(Date(at))
}

@Composable
fun PillView(p: Pill) {
    if (p.text.isEmpty()) return
    val c = toneColor(p.tone)
    // Only what asks for something has a ground of its own. What is done or goes on by itself is one quiet word.
    if (p.tone !in listOf("need", "bad", "review")) return Text(p.text, color = if (p.tone == "work") c else MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium, maxLines = 1)
    Row(Modifier.clip(RoundedCornerShape(50)).background(c.copy(alpha = 0.14f)).padding(horizontal = 8.dp, vertical = 3.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
        Text(p.text, color = c, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
fun Hint(text: String, modifier: Modifier = Modifier, lines: Int = Int.MAX_VALUE) = Text(text, modifier, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, maxLines = lines, overflow = TextOverflow.Ellipsis)

@Composable
fun Panel(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) =
    Surface(modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainer) { Column(Modifier.padding(14.dp), Arrangement.spacedBy(8.dp), content = content) }

@Composable
fun Fold(title: String, open: Boolean, key: String = title, small: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    var choice by rememberSaveable(key) { mutableStateOf<Boolean?>(null) }
    val shown = choice ?: open
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().clickable { choice = !shown }.heightIn(min = 44.dp).padding(vertical = 6.dp).semantics { heading() }, verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f), style = if (small) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Icon(if (shown) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown, stringResource(if (shown) R.string.collapse else R.string.expand), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (shown) Column(Modifier.padding(bottom = 6.dp), Arrangement.spacedBy(8.dp), content = content)
    }
}

@Composable
fun Code(text: String, wrap: Boolean = false) = SelectionContainer { CodeText(text, wrap) }

/** Without a selection of its own, so that one selection can run through a whole answer. */
@Composable
fun CodeText(text: String, wrap: Boolean = false) = Column(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.small).background(MaterialTheme.colorScheme.surfaceContainerHigh)) {
    if (text.length > 20) DisableSelection { CopyButton(text, Modifier.align(Alignment.End)) }
    Text(
        text, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall,
        modifier = Modifier.fillMaxWidth().then(if (wrap) Modifier else Modifier.horizontalScroll(rememberScrollState())).padding(10.dp),
    )
}

@Composable
fun Confirm(title: String, text: String, ok: String, danger: Boolean = false, onNo: () -> Unit, onYes: () -> Unit) = AlertDialog(
    onDismissRequest = onNo, title = { Text(title) }, text = if (text.isEmpty()) null else ({ Text(text) }),
    confirmButton = { TextButton({ onNo(); onYes() }) { Text(ok, color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary) } },
    dismissButton = { TextButton(onNo) { Text(stringResource(R.string.go_back)) } },
)

/** Android says by itself that something was copied from version 13 on. */
fun copyText(c: Context, text: String) {
    c.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Drift", text))
    if (Build.VERSION.SDK_INT < 33) say(c.getString(R.string.copied))
}

@Composable
fun CopyButton(text: String, modifier: Modifier = Modifier, label: Int = R.string.copy) {
    val c = LocalContext.current
    TextButton({ copyText(c, text) }, modifier, contentPadding = PaddingValues(horizontal = 10.dp)) { Text(stringResource(label), style = MaterialTheme.typography.labelMedium) }
}

/** Where files of a computer are put to be opened by another app; cleared at the start of the app. */
fun cacheFile(c: Context, key: String, name: String): File =
    File(c.cacheDir, "in/${sha256(key.toByteArray()).take(8).joinToString("") { "%02x".format(it) }}/${name.replace(Regex("""[\\/:*?"<>|]"""), "_").ifEmpty { "file" }}")

fun openFile(c: Context, f: File) {
    val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(f.extension.lowercase()) ?: "application/octet-stream"
    val uri = FileProvider.getUriForFile(c, "${c.packageName}.files", f)
    val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    val send = Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    try {
        c.startActivity(Intent.createChooser(view, f.name).putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(send)))
    } catch (_: ActivityNotFoundException) {
        say(c.getString(R.string.err_no_app))
    }
}

private fun decode(f: File, max: Int): ImageBitmap? {
    val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(f.path, o)
    if (o.outWidth <= 0) return null
    var n = 1
    while (maxOf(o.outWidth, o.outHeight) / n > max) n *= 2
    return BitmapFactory.decodeFile(f.path, BitmapFactory.Options().apply { inSampleSize = n })?.asImageBitmap()
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Files(task: String, items: List<FileItem>, link: PcLink, scope: CoroutineScope) {
    val c = LocalContext.current
    fun target(x: FileItem) = cacheFile(c, "${link.pc.id}/$task/${x.ref}", x.name)
    for (x in items.filter { it.image }) {
        val image by produceState<ImageBitmap?>(null, x.ref) {
            value = withContext(Dispatchers.IO) { runCatching { val f = target(x); if (!f.exists()) link.download(task, x.ref, f); decode(f, 1600) }.getOrNull() }
        }
        image?.let { Image(it, x.name, Modifier.fillMaxWidth().heightIn(max = 320.dp).clip(MaterialTheme.shapes.small).clickable { openFile(c, target(x)) }, contentScale = ContentScale.Fit) }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        for (x in items) {
            var busy by remember(x.ref) { mutableStateOf(false) }
            SoftButton({
                busy = true
                scope.attempt(c, { busy = false }) { val f = target(x); link.download(task, x.ref, f); openFile(c, f) }
            }, enabled = !busy) { Text(if (busy) "${x.name} …" else x.name, maxLines = 1, overflow = TextOverflow.MiddleEllipsis) }
        }
    }
}

/** Draws the pieces the computer puts a page together from. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Blocks(blocks: List<Block>, link: PcLink, scope: CoroutineScope, open: (String) -> Unit, propose: (Block) -> Unit = {}, share: (Block) -> Unit = {}, level: String = "view", issue: (String) -> Unit = {}) {
    for (b in blocks) when (b.t) {
        "md" -> Markdown(b.text)
        "p" -> SelectionContainer { Text(b.text, style = MaterialTheme.typography.bodyMedium) }
        "h" -> Text(b.text, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp).semantics { heading() })
        "hint" -> Hint(b.text)
        "code" -> Code(b.text)
        "list" -> SelectionContainer { Column(verticalArrangement = Arrangement.spacedBy(3.dp)) { for (x in b.items) Text("•  ${x.jsonPrimitive.contentOrNull}", style = MaterialTheme.typography.bodyMedium) } }
        "facts" -> for (r in b.rows) Column { Hint(r.getOrElse(0) { "" }); SelectionContainer { Text(r.getOrElse(1) { "" }, style = MaterialTheme.typography.bodyMedium) } }
        "rows" -> {
            val rows = b.itemsAs<RowItem>()
            rows.forEachIndexed { i, r ->
                Row(Modifier.fillMaxWidth().then(if (r.open.isEmpty()) Modifier else Modifier.clickable { open(r.open) }.heightIn(min = 48.dp)).padding(vertical = 6.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    // A time beside a long text leaves neither enough room.
                    val under = r.side.length > 5 && r.sub.isNotEmpty()
                    Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
                        Text(r.title, style = MaterialTheme.typography.bodyMedium)
                        if (r.sub.isNotEmpty()) Hint(r.sub, lines = 3)
                        if (under) Hint(r.side)
                    }
                    if (r.side.isNotEmpty() && !under) Hint(r.side)
                    r.pill?.let { PillView(it) }
                    if (r.open.isNotEmpty()) Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.outline)
                }
                if (i < rows.lastIndex) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
        "files" -> Files(b.task, b.itemsAs(), link, scope)
        "propose" -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(b.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            Hint(b.text)
            if (b.taken) Hint(stringResource(R.string.taken)) else if (level == "full") SoftButton({ propose(b) }) { Text(stringResource(R.string.take)) }
        }
        "share" -> if (level == "full") MainButton({ share(b) }) { Text(stringResource(if (b.again) R.string.share_again else R.string.share_do, b.channel)) }
        "issue" -> FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val c = LocalContext.current
            if (level == "full") SoftButton({ issue(b.id) }) { Text(stringResource(if (b.again) R.string.report_again else R.string.report_do)) }
            if (b.url.isNotEmpty()) TextButton({ openWeb(c, b.url) }) { Text(stringResource(R.string.issue_original)) }
        }
        "fold" -> Fold(b.title, false, "fold-${b.title}", small = true) { Blocks(b.blocks, link, scope, open, propose, share, level, issue) }
    }
}
