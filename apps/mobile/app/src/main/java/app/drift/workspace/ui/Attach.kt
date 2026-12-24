package app.drift.workspace.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.speech.RecognizerIntent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.drift.workspace.R
import app.drift.workspace.link.PcLink
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.asRequestBody
import java.io.File
import java.util.Locale
import java.util.UUID

/**
 * A file chosen or shared by the user, copied at once: the permission to read the original ends
 * with the screen it came from.
 */
suspend fun takeIn(c: Context, uris: List<Uri>): List<File> = withContext(Dispatchers.IO) {
    uris.take(20).mapNotNull { u ->
        runCatching {
            // Another app must not make this one read its own private files.
            require(u.scheme == "content" && u.authority?.startsWith(c.packageName) != true)
            val name = c.contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
            val f = File(c.cacheDir, "out/${UUID.randomUUID()}/${File(name ?: "file").name.ifEmpty { "file" }}")
            f.parentFile!!.mkdirs()
            c.contentResolver.openInputStream(u)!!.use { i -> f.outputStream().use(i::copyTo) }
            f
        }.getOrNull()
    }
}

suspend fun PcLink.uploadAll(files: List<File>): JsonArray =
    JsonArray(files.map { JsonPrimitive(upload(it.name, it.asRequestBody("application/octet-stream".toMediaType()))) })

@Composable
fun AttachButton(onFiles: (List<Uri>) -> Unit) {
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { if (it.isNotEmpty()) onFiles(it) }
    IconButton({ pick.launch(arrayOf("*/*")) }) { Icon(painterResource(R.drawable.ic_attach), stringResource(R.string.attach)) }
}

/** The phone's own speech input; Drift only gets the text, into the field, to be read before it is sent. */
@Composable
fun MicButton(onText: (String) -> Unit) {
    val c = LocalContext.current
    val intent = remember { Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM).putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag()) }
    val there = remember { intent.resolveActivity(c.packageManager) != null }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        if (r.resultCode == Activity.RESULT_OK) r.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let(onText)
    }
    if (there) IconButton({ ask.launch(intent) }) { Icon(painterResource(R.drawable.ic_mic), stringResource(R.string.mic)) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FileChips(files: List<File>, remove: (File) -> Unit) {
    if (files.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (f in files) InputChip(true, { remove(f) }, { Text(f.name, maxLines = 1, overflow = TextOverflow.MiddleEllipsis) }, trailingIcon = { Icon(Icons.Default.Close, stringResource(R.string.remove_file)) })
    }
}

fun joinText(old: String, more: String): String = if (old.isBlank()) more else "${old.trimEnd()} $more"
