package app.drift.workspace.ui

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LifecycleResumeEffect
import app.drift.workspace.PcView
import app.drift.workspace.R
import app.drift.workspace.link.Conn
import app.drift.workspace.link.base64Url
import app.drift.workspace.link.sha256

/** What one task's page keeps on the phone is not for the page of another task, which has the same address. */
private fun onlyFor(c: Context, task: String) {
    val kept = c.getSharedPreferences("preview", Context.MODE_PRIVATE)
    if (kept.getString("task", null) == task) return
    CookieManager.getInstance().removeAllCookies(null)
    WebStorage.getInstance().deleteAllData()
    kept.edit().putString("task", task).apply()
}

/**
 * The web page a task works on, passed on by the computer. The computer decides what is shown: the
 * phone names the task. Only the computer's own certificate is accepted, and other addresses open
 * in the phone's browser instead.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun PreviewScreen(p: PcView, task: String) {
    val c = LocalContext.current
    var start by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<Int?>(null) }
    var busy by remember { mutableStateOf(true) }
    var tries by remember { mutableIntStateOf(0) }
    var again by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var back by remember { mutableStateOf(false) }
    var forward by remember { mutableStateOf(false) }
    val online = p.state.conn == Conn.Online

    // The way to the computer can be another one after a change of network: then the page starts again.
    LaunchedEffect(tries, online, p.link.host) {
        if (!online) return@LaunchedEffect
        try {
            // Not opened again without need: what was typed into the page would be gone.
            if (start != null && problem == null && start!!.startsWith("https://${p.link.host}:") && p.link.previewOpen(task)) return@LaunchedEffect
            problem = null
            busy = true
            val url = p.link.preview(task)
            onlyFor(c, "${p.pc.id}/$task")
            start = url
        } catch (e: java.io.IOException) {
            busy = false
            problem = errorText(e)
        }
    }

    val web = remember {
        WebView(c).apply {
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            settings.builtInZoomControls = true
            settings.displayZoomControls = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = object : WebViewClient() {
                private fun own(u: Uri?): Boolean = start?.let { val s = Uri.parse(it); u?.scheme == "https" && u.authority == s.authority } == true
                override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                    val cert = error.certificate.x509Certificate
                    if (own(Uri.parse(error.url)) && cert != null && base64Url(sha256(cert.encoded)) == p.pc.pin) handler.proceed() else handler.cancel()
                }
                override fun shouldOverrideUrlLoading(view: WebView, r: WebResourceRequest): Boolean {
                    if (own(r.url)) return false
                    if (r.isForMainFrame && r.hasGesture() && r.url.scheme in listOf("http", "https")) runCatching { c.startActivity(Intent(Intent.ACTION_VIEW, r.url)) }
                    return r.isForMainFrame
                }
                override fun onPageStarted(view: WebView, url: String, icon: Bitmap?) { busy = true; failed = false }
                override fun onPageFinished(view: WebView, url: String) { busy = false; if (!failed) again = false }
                /** For example after the computer was restarted. Once: then the user decides. */
                private fun reopen(what: Int) {
                    failed = true
                    if (again) problem = what else { again = true; start = null; tries++ }
                }
                override fun doUpdateVisitedHistory(view: WebView, url: String, reload: Boolean) { back = view.canGoBack(); forward = view.canGoForward() }
                override fun onReceivedHttpError(view: WebView, r: WebResourceRequest, res: WebResourceResponse) {
                    if (!r.isForMainFrame) return
                    when (res.responseHeaders.entries.find { it.key.equals("x-drift-preview", true) }?.value) {
                        "not_running" -> { failed = true; problem = R.string.preview_not_running }
                        "expired" -> reopen(R.string.preview_ended)
                    }
                }
                override fun onReceivedError(view: WebView, r: WebResourceRequest, e: WebResourceError) { if (r.isForMainFrame) reopen(R.string.preview_unreachable) }
            }
        }
    }
    LaunchedEffect(start) { start?.let { web.loadUrl(it) } }
    DisposableEffect(web) { onDispose { web.stopLoading(); web.destroy() } }
    LifecycleResumeEffect(web) { web.onResume(); onPauseOrDispose { web.onPause() } }
    BackHandler(back) { web.goBack() }

    Column(Modifier.fillMaxSize().imePadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f).padding(horizontal = 8.dp)) { StaleNote(p) }
            IconButton({ web.goBack() }, enabled = back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.preview_back)) }
            IconButton({ web.goForward() }, enabled = forward) { Icon(Icons.AutoMirrored.Filled.ArrowForward, stringResource(R.string.preview_forward)) }
            IconButton({ if (problem != null || start == null) { start = null; tries++ } else web.reload() }) { Icon(Icons.Default.Refresh, stringResource(R.string.preview_reload)) }
        }
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        Box(Modifier.fillMaxSize()) {
            // Kept while something is wrong: what was typed into the page is still there afterwards.
            AndroidView({ web }, Modifier.fillMaxSize())
            problem?.let { m ->
                Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
                    Panel(Modifier.padding(16.dp)) {
                        Text(stringResource(m))
                        FilledTonalButton({ start = null; tries++ }) { Text(stringResource(R.string.retry)) }
                    }
                }
            }
        }
    }
}
