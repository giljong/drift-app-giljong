package app.drift.workspace.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS
import android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
import android.provider.Settings.EXTRA_APP_PACKAGE
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.drift.workspace.ALERT_KINDS
import app.drift.workspace.BuildConfig
import app.drift.workspace.DriftApp
import app.drift.workspace.PcView
import app.drift.workspace.R
import app.drift.workspace.Update
import app.drift.workspace.link.Conn
import app.drift.workspace.link.isPrivateNet
import app.drift.workspace.link.Pairing
import app.drift.workspace.link.PairingLink
import app.drift.workspace.link.Section
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.CancellationException

/** `given`: the code came with the link that opened the app; the user still starts it here. */
@Composable
fun PairScreen(app: DriftApp, given: String, done: () -> Unit) {
    val c = LocalContext.current
    var link by remember { mutableStateOf(PairingLink.parse(given)) }
    var typed by rememberSaveable { mutableStateOf("") }
    var pairing by remember { mutableStateOf<Pairing?>(null) }
    var problem by remember { mutableStateOf<Int?>(null) }
    val scan = rememberLauncherForActivityResult(ScanContract()) { r -> r.contents?.let { link = PairingLink.parse(it); problem = if (link == null) R.string.not_a_code else null } }
    val prompt = stringResource(R.string.scan_prompt)
    fun look() = scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setBeepEnabled(false).setOrientationLocked(false).setPrompt(prompt))
    val notify = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { done() }
    val run = pairing
    LaunchedEffect(run) {
        if (run != null) try {
            app.add(run.run())
            // Asked now, when it is clear what the notifications are about.
            if (Build.VERSION.SDK_INT >= 33) notify.launch(Manifest.permission.POST_NOTIFICATIONS) else done()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = errorText(e)
            pairing = null
            link = null
        }
    }
    val focus = LocalFocusManager.current
    val scroll = rememberScrollState()
    fun checkLink() {
        if (typed.isBlank()) return
        focus.clearFocus()
        link = PairingLink.parse(typed)
        problem = if (link == null) R.string.not_a_code else null
    }
    LaunchedEffect(problem, link) { if (problem != null || link != null) scroll.scrollTo(0) }
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(scroll).padding(20.dp), Arrangement.spacedBy(14.dp)) {
        val at = link
        problem?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
        when {
            run != null -> {
                Text(stringResource(R.string.pair_wait, at?.name ?: ""), style = MaterialTheme.typography.titleMedium)
                Text(run.check, fontSize = 48.sp, letterSpacing = 8.sp, fontWeight = FontWeight.Bold)
                Text(stringResource(R.string.pair_wait_sub))
                Loading()
                TextButton({ pairing = null; link = null }) { Text(stringResource(R.string.cancel)) }
            }
            at != null -> {
                Text(stringResource(R.string.pair_found, at.name), style = MaterialTheme.typography.titleMedium)
                Hint(at.addresses.joinToString(", "))
                // By its key or by the name it gives itself; that name is no proof, so the user decides.
                app.saved.value.pcs.find { it.pin == at.pin || (at.host.isNotEmpty() && it.host == at.host) }?.let { Text(stringResource(R.string.pair_replaces, it.name)) }
                MainButton({ problem = null; pairing = Pairing(at, app.phoneName()) }) { Text(stringResource(R.string.connect)) }
                TextButton({ link = null }) { Text(stringResource(R.string.cancel)) }
            }
            else -> {
                Text(stringResource(R.string.pair_how))
                MainButton({ look() }) { Text(stringResource(R.string.scan)) }
                OutlinedTextField(typed, { typed = it; problem = null }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.paste_link)) },
                    singleLine = true, keyboardActions = KeyboardActions(onDone = { checkLink() }))
                SoftButton({ checkLink() }, enabled = typed.isNotBlank()) { Text(stringResource(R.string.next)) }
                Hint(stringResource(R.string.pair_network))
            }
        }
    }
}

@Composable
private fun Toggle(text: String, on: Boolean, sub: String = "", set: (Boolean) -> Unit) =
    Row(Modifier.fillMaxWidth().toggleable(on, role = Role.Switch, onValueChange = set).padding(vertical = 6.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) { Text(text, style = MaterialTheme.typography.bodyLarge); if (sub.isNotEmpty()) Hint(sub) }
        Switch(on, null)
    }

@SuppressLint("BatteryLife")
@Composable
fun SettingsScreen(app: DriftApp, pcs: List<PcView>, open: (String) -> Unit) {
    val c = LocalContext.current
    val saved by app.saved.collectAsStateWithLifecycle()
    val s = saved.settings
    // Asked again when the user comes back from the system's settings.
    val shown by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsStateWithLifecycle()
    var removing by remember { mutableStateOf<PcView?>(null) }
    var addressOf by remember { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.pcs), style = MaterialTheme.typography.titleSmall)
        for (p in pcs) {
            val pc = saved.pcs.find { it.id == p.pc.id } ?: p.pc
            Panel {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) { Dot(p.state.conn); Text(pc.name, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium) }
                Hint(connText(p))
                Hint(stringResource(R.string.may, stringResource(when (pc.level) { "full" -> R.string.level_full; "answer" -> R.string.level_answer; else -> R.string.level_view })))
                Hint(pc.addresses.joinToString(", "))
                // Said when it helps: the computer cannot be reached from here.
                if (p.state.conn != Conn.Online) Hint(stringResource(if (pc.addresses.any(::isPrivateNet)) R.string.out_check else R.string.out_setup))
                val folders = p.state.snapshot.folders.take(12)
                if (folders.isNotEmpty()) Fold(stringResource(R.string.folders_notify), false, "mute-${pc.id}", small = true) {
                    for (f in folders) Toggle(f.name, f.path !in pc.muted) { on -> p.link.change { it.copy(muted = if (on) it.muted - f.path else it.muted + f.path) } }
                }
                if (addressOf == pc.id) {
                    var a by rememberSaveable { mutableStateOf("") }
                    OutlinedTextField(a, { a = it.trim() }, Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.address)) }, supportingText = { Text(stringResource(R.string.address_sub)) }, singleLine = true)
                    val port = pc.addresses.firstOrNull()?.substringAfterLast(':') ?: "47830"
                    val full = if (Regex(""":\d+$""").containsMatchIn(a)) a else "$a:$port"
                    SoftButton({ p.link.change { it.copy(addresses = (listOf(full) + it.addresses).distinct()) }; p.link.kick(); addressOf = null }, enabled = Regex("""[\w.\-]+:\d{2,5}""").matches(full)) { Text(stringResource(R.string.add)) }
                }
                Column {
                    val line = MaterialTheme.colorScheme.outlineVariant
                    HorizontalDivider(color = line)
                    ActionRow(stringResource(R.string.usage), p.state.conn == Conn.Online) { open("usage/${pc.id}") }
                    HorizontalDivider(color = line)
                    ActionRow(stringResource(R.string.add_address)) { addressOf = if (addressOf == pc.id) null else pc.id }
                    HorizontalDivider(color = line)
                    ActionRow(stringResource(R.string.remove_pc), danger = true) { removing = p }
                }
            }
        }
        SoftButton({ open("pair") }) { Text(stringResource(R.string.add_pc)) }

        Text(stringResource(R.string.notifications), style = MaterialTheme.typography.titleSmall)
        Panel {
            Toggle(stringResource(R.string.background), s.background, stringResource(R.string.background_sub)) { on -> app.settings { it.copy(background = on) } }
            if (s.background && !remember(shown) { c.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(c.packageName) }) {
                Hint(stringResource(R.string.battery_sub))
                TextButton({ runCatching { c.startActivity(Intent(ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${c.packageName}"))) } }) { Text(stringResource(R.string.battery)) }
            }
            Fold(stringResource(R.string.which), false, "which", small = true) {
                for (k in ALERT_KINDS) Toggle(stringResource(kindName(k)), k !in s.off) { on -> app.settings { it.copy(off = if (on) it.off - k else it.off + k) } }
            }
            TextButton({ c.startActivity(Intent(ACTION_APP_NOTIFICATION_SETTINGS).putExtra(EXTRA_APP_PACKAGE, c.packageName)) }) { Text(stringResource(R.string.system_notifications)) }
        }

        Text(stringResource(R.string.security), style = MaterialTheme.typography.titleSmall)
        Panel {
            val can = remember(shown) { BiometricManager.from(c).canAuthenticate(LOCK_WITH) == BiometricManager.BIOMETRIC_SUCCESS }
            Toggle(stringResource(R.string.lock), s.lock, stringResource(if (can) R.string.lock_sub else R.string.lock_cannot)) { on -> if (can || !on) app.settings { it.copy(lock = on) } }
        }
        Text(stringResource(R.string.update), style = MaterialTheme.typography.titleSmall)
        UpdatePanel(app)
        TextButton({ open("licenses") }) { Text(stringResource(R.string.licenses)) }
    }
    removing?.let { p -> Confirm(stringResource(R.string.remove_pc), stringResource(R.string.remove_pc_sub, p.pc.name), stringResource(R.string.remove_pc), true, { removing = null }) { app.remove(p.pc.id) } }
}

@Composable
private fun UpdatePanel(app: DriftApp) {
    val c = LocalContext.current
    val u by app.updates.state.collectAsStateWithLifecycle()
    var asking by remember { mutableStateOf(false) }
    Panel {
        Hint(stringResource(R.string.version, BuildConfig.VERSION_NAME))
        when (val x = u) {
            Update.None -> TextButton({
                asking = true
                app.updates.check(true) { ok -> asking = false; if (!ok) say(c.getString(R.string.update_unasked)) else if (app.updates.state.value == Update.None) say(c.getString(R.string.update_newest)) }
            }, enabled = !asking) { Text(stringResource(R.string.update_check)) }
            is Update.There -> {
                Text(stringResource(R.string.update_there, x.at.version), style = MaterialTheme.typography.bodyLarge)
                x.problem?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                if (x.at.notes.isNotBlank()) Fold(stringResource(R.string.update_notes), false, "update-${x.at.version}", small = true) { Text(x.at.notes, style = MaterialTheme.typography.bodySmall) }
                MainButton({ app.updates.load() }) { Text(stringResource(R.string.update_load, (x.at.size / 1_000_000).coerceAtLeast(1).toInt())) }
                TextButton({ openWeb(c, "https://github.com/${BuildConfig.UPDATE_REPO}/releases/tag/${x.at.tag}") }) { Text(stringResource(R.string.update_page)) }
            }
            is Update.Loading -> { Text(stringResource(R.string.update_loading, x.percent)); TextButton({ app.updates.cancel() }) { Text(stringResource(R.string.cancel)) } }
            is Update.Ready -> {
                Text(stringResource(R.string.update_ready, x.at.version))
                Hint(stringResource(R.string.update_ready_sub))
                MainButton({ runCatching { app.updates.install(c) }.onFailure { say(c.getString(R.string.update_failed)) } }) { Text(stringResource(R.string.update_install)) }
            }
        }
    }
}

const val LOCK_WITH = BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL

private fun kindName(k: String): Int = when (k) {
    "approval" -> R.string.kind_approval
    "question" -> R.string.kind_question
    "qa" -> R.string.kind_qa
    "needsUser" -> R.string.kind_needs
    "done" -> R.string.kind_done
    "failed" -> R.string.kind_failed
    "handoff" -> R.string.kind_handoff
    "limit" -> R.string.kind_limit
    "origin" -> R.string.kind_origin
    "team" -> R.string.kind_team
    else -> R.string.kind_connection
}

@Composable
fun LicensesScreen() {
    val c = LocalContext.current
    val lines = remember { c.resources.openRawResource(R.raw.notices).bufferedReader().readLines() }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp)) { items(lines) { Text(it, style = MaterialTheme.typography.bodySmall) } }
}

@Composable
fun UsageScreen(p: PcView, project: String = "") {
    val scope = rememberCoroutineScope()
    var sections by remember { mutableStateOf<List<Section>?>(null) }
    var failed by remember { mutableStateOf<Throwable?>(null) }
    LaunchedEffect(p.state.conn) { if (p.state.conn == Conn.Online) try { sections = p.link.usage(project) } catch (e: java.io.IOException) { failed = e } }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(12.dp)) {
        StaleNote(p)
        if (project.isNotEmpty()) p.state.snapshot.allProjects.find { it.dir == project }?.let { Text(it.name, style = MaterialTheme.typography.titleMedium) }
        val s = sections
        if (s == null) failed?.let { Text(stringResource(errorText(it))) } ?: Loading()
        else for (x in s) Panel { Text(x.title, style = MaterialTheme.typography.titleSmall); Blocks(x.blocks, p.link, scope, {}) }
    }
}
