package app.drift.workspace

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES
import androidx.core.content.FileProvider
import app.drift.workspace.link.json
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.concurrent.TimeUnit

/** What the releases of the app's own repository say. Plain rules, without the phone. */
object Releases {
    const val TAG = "workspace-"
    private const val APK = "Drift-Mobile-"

    @Serializable data class Asset(val name: String = "", val size: Long = 0)
    @Serializable data class Release(@SerialName("tag_name") val tag: String = "", val body: String? = null, val draft: Boolean = false, val assets: List<Asset> = emptyList())
    data class Found(val version: String, val tag: String, val file: String, val size: Long, val notes: String)

    private fun parts(v: String): List<Int>? = Regex("""(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-beta\.(\d{1,6}))?""").matchEntire(v)?.groupValues?.drop(1)?.map { it.toIntOrNull() ?: Int.MAX_VALUE }
    fun newer(a: String, b: String): Boolean {
        val x = parts(a) ?: return false
        val y = parts(b) ?: return false
        return x.zip(y).firstOrNull { (p, q) -> p != q }?.let { (p, q) -> p > q } ?: false
    }

    fun newest(list: List<Release>, current: String): Found? = list.filter { r -> !r.draft && Regex("[\\w.-]+").matches(r.tag) && r.tag.startsWith(TAG) && listOf("SHA256SUMS", "SHA256SUMS.sig").all { n -> r.assets.any { it.name == n } } }
        .mapNotNull { r -> r.assets.firstOrNull { it.name.startsWith(APK) && it.name.endsWith(".apk") }?.let { Found(it.name.removePrefix(APK).removeSuffix(".apk"), r.tag, it.name, it.size, r.body.orEmpty().take(8000)) } }
        .filter { newer(it.version, current) }.reduceOrNull { a, b -> if (newer(b.version, a.version)) b else a }

    /** SHA-256 the publisher signed for [file]; null when the list is not theirs or does not name it. */
    fun signedHash(list: String, signature: String, key: String, file: String): String? = runCatching {
        val pub = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode(key)))
        val good = Signature.getInstance("SHA256withECDSA").run { initVerify(pub); update(list.toByteArray()); verify(Base64.getDecoder().decode(signature.trim())) }
        if (!good) null else list.lines().firstOrNull { it.length > 66 && it.substring(66) == file }?.substring(0, 64)?.takeIf { Regex("[0-9a-f]{64}").matches(it) }
    }.getOrNull()
}

sealed interface Update {
    data object None : Update
    data class There(val at: Releases.Found, val problem: Int? = null) : Update
    data class Loading(val at: Releases.Found, val percent: Int) : Update
    /** Checked, and waiting for the user to let Android install it. */
    data class Ready(val at: Releases.Found) : Update
}

/**
 * Looks at the public releases, without any account. A file is handed to Android's installer only when the publisher
 * signed its checksum and it is this very app, newer, with the same signing key. Installing is always the user's step there.
 */
class Updates(private val app: Context, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow<Update>(Update.None)
    val state: StateFlow<Update> = _state
    private val http = OkHttpClient.Builder().callTimeout(20, TimeUnit.MINUTES).followSslRedirects(false).build()
    private val dir = File(app.cacheDir, "update")
    private val file = File(dir, "drift.apk")
    private var last = 0L
    private var job: Job? = null

    private fun get(url: String): okhttp3.Response = http.newCall(Request.Builder().url(url).header("user-agent", "Drift").build()).execute()
    private fun text(url: String): String = get(url).use { if (!it.isSuccessful) throw IOException("HTTP ${it.code}"); it.body.string().take(2_000_000) }
    private fun at(f: Releases.Found, name: String) = "https://github.com/${BuildConfig.UPDATE_REPO}/releases/download/${f.tag}/$name"

    /** Twice a day at most, or when the user asks. The answer is whether it could be asked. */
    fun check(force: Boolean = false, done: (Boolean) -> Unit = {}) {
        val now = System.currentTimeMillis()
        if (_state.value is Update.Loading || _state.value is Update.Ready || (!force && now - last < 12 * 3_600_000L)) return
        last = now
        scope.launch(Dispatchers.IO) {
            val ok = runCatching {
                val list = json.decodeFromString<List<Releases.Release>>(text("https://api.github.com/repos/${BuildConfig.UPDATE_REPO}/releases?per_page=30"))
                _state.value = Releases.newest(list, BuildConfig.VERSION_NAME)?.let { Update.There(it) } ?: Update.None
            }.isSuccess
            if (!ok) last = 0
            done(ok)
        }
    }

    fun load() {
        val f = (_state.value as? Update.There)?.at ?: return
        _state.value = Update.Loading(f, 0)
        job = scope.launch(Dispatchers.IO) {
            try {
                dir.deleteRecursively(); dir.mkdirs()
                val want = Releases.signedHash(text(at(f, "SHA256SUMS")), text(at(f, "SHA256SUMS.sig")), BuildConfig.UPDATE_KEY, f.file) ?: throw SecurityException()
                val hash = MessageDigest.getInstance("SHA-256")
                get(at(f, f.file)).use { r ->
                    if (!r.isSuccessful) throw IOException("HTTP ${r.code}")
                    val total = r.body.contentLength().takeIf { it > 0 } ?: f.size
                    var n = 0L
                    file.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        val from = r.body.byteStream()
                        while (true) {
                            ensureActive()
                            val k = from.read(buf)
                            if (k < 0) break
                            n += k
                            if (n > 200_000_000) throw IOException("too large")
                            hash.update(buf, 0, k); out.write(buf, 0, k)
                            val p = if (total > 0) (n * 100 / total).toInt().coerceIn(0, 100) else 0
                            if ((_state.value as? Update.Loading)?.percent != p) _state.value = Update.Loading(f, p)
                        }
                    }
                }
                if (hash.digest().joinToString("") { "%02x".format(it) } != want || !sameApp()) throw SecurityException()
                _state.value = Update.Ready(f)
            } catch (e: Exception) {
                dir.deleteRecursively()
                _state.value = Update.There(f, if (e is CancellationException) null else if (e is SecurityException) R.string.update_wrong else R.string.update_failed)
                if (e is CancellationException) throw e
            }
        }
    }
    fun cancel() { job?.cancel() }

    @Suppress("DEPRECATION")
    private fun signers(p: PackageInfo?): Set<String> = p?.signingInfo?.apkContentsSigners.orEmpty().map { it.toCharsString() }.toSet()
    /** This app, newer, and signed with the key of the one that is running. Android checks the same once more. */
    private fun sameApp(): Boolean {
        val pm = app.packageManager
        val new = pm.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNING_CERTIFICATES) ?: return false
        val own = pm.getPackageInfo(app.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        return new.packageName == app.packageName && new.longVersionCode > own.longVersionCode && signers(new).isNotEmpty() && signers(new) == signers(own)
    }

    /** Opens Android's own installer, or first the setting that lets this app ask for it. */
    fun install(c: Context) {
        if (_state.value !is Update.Ready) return
        if (!file.exists()) { _state.value = Update.None; check(true); return }
        if (!c.packageManager.canRequestPackageInstalls()) {
            c.startActivity(Intent(ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${c.packageName}")))
            return
        }
        val uri = FileProvider.getUriForFile(c, "${c.packageName}.files", file)
        c.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }
}
