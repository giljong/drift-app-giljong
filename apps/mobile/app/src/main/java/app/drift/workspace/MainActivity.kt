package app.drift.workspace

import android.content.Intent
import android.net.Uri
import app.drift.workspace.ui.forgetExcept
import app.drift.workspace.link.Conn
import app.drift.workspace.ui.StaleNote
import app.drift.workspace.ui.titles
import app.drift.workspace.ui.cramped
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.saveable.SaveableStateHolder
import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.biometric.BiometricPrompt
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.ui.graphics.Color
import app.drift.workspace.ui.AccentFill
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import app.drift.workspace.ui.IssueScreen
import app.drift.workspace.ui.LicensesScreen
import app.drift.workspace.ui.ReportScreen
import app.drift.workspace.ui.ChangesScreen
import app.drift.workspace.ui.DecisionList
import app.drift.workspace.ui.Draft
import app.drift.workspace.ui.DriftTheme
import app.drift.workspace.ui.Hint
import app.drift.workspace.ui.LOCK_WITH
import app.drift.workspace.ui.LogScreen
import app.drift.workspace.ui.NewTask
import app.drift.workspace.ui.NotesScreen
import app.drift.workspace.ui.PreviewScreen
import app.drift.workspace.ui.PairScreen
import app.drift.workspace.ui.SettingsScreen
import app.drift.workspace.ui.TaskList
import app.drift.workspace.ui.TaskScreen
import app.drift.workspace.ui.TeamScreen
import app.drift.workspace.ui.TeamTaskScreen
import app.drift.workspace.ui.UsageScreen
import app.drift.workspace.ui.messages
import app.drift.workspace.ui.say
import app.drift.workspace.ui.takeIn
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/** Places are plain strings such as `task/<pc>/<id>`; links and notifications name them the same way. */
private val TABS = listOf("tasks", "decisions", "team", "settings")

class MainActivity : FragmentActivity() {
    private val app get() = application as DriftApp
    private val stack = mutableStateListOf("tasks")
    private val draft = Draft()
    private var pairLink by mutableStateOf("")
    private var locked by mutableStateOf(false)
    private var leftAt = 0L
    private lateinit var places: SaveableStateHolder
    private val visited = mutableSetOf<String>()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        enableEdgeToEdge()
        locked = app.saved.value.settings.lock
        state?.getStringArrayList("stack")?.let { stack.clear(); stack.addAll(it) }
        draft.text = state?.getString("draft").orEmpty()
        draft.next = state?.getString("draft.next").orEmpty()
        draft.restoreAttempt(state?.getString("draft.attempt"))
        draft.preparing = state?.getBoolean("draft.preparing") == true
        if (state == null) arrive(intent)
        setContent { DriftTheme { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { if (locked) Locked() else Shell() } } }
    }
    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putStringArrayList("stack", ArrayList(stack))
        out.putString("draft", draft.text)
        out.putString("draft.next", draft.next)
        out.putString("draft.attempt", draft.saveAttempt())
        out.putBoolean("draft.preparing", draft.preparing)
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); arrive(intent) }

    override fun onStart() {
        super.onStart()
        val lock = app.saved.value.settings.lock
        // A short look at another app does not lock.
        if (lock && leftAt > 0 && SystemClock.elapsedRealtime() - leftAt > 60_000) locked = true
        if (locked) unlock()
        // Nor is the content in the list of recent apps while the lock is on.
        if (lock) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
    override fun onResume() { super.onResume(); app.notices.status() }
    override fun onStop() { super.onStop(); leftAt = SystemClock.elapsedRealtime() }

    private fun unlock() {
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { locked = false }
        })
        prompt.authenticate(BiometricPrompt.PromptInfo.Builder().setTitle(getString(R.string.unlock)).setAllowedAuthenticators(LOCK_WITH).build())
    }

    private fun go(place: String) {
        if (place == "pair") pairLink = ""
        if (place in TABS) { stack.clear(); stack.add(place) } else if (stack.lastOrNull() != place) stack.add(place)
    }

    /** A notification, the widget, a shortcut, the QR code or something shared by another app. */
    private fun arrive(i: Intent) {
        when (i.action) {
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
                i.getStringExtra(Intent.EXTRA_TEXT)?.let { draft.text = listOf(draft.text, it.take(20_000)).filter(String::isNotBlank).joinToString("\n") }
                val uris = if (i.action == Intent.ACTION_SEND) listOfNotNull(IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java)) else IntentCompat.getParcelableArrayListExtra(i, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
                if (uris.isNotEmpty()) lifecycleScope.launch {
                    val files = takeIn(this@MainActivity, uris)
                    draft.files += files
                    if (files.size < uris.size) say(getString(R.string.err_file))
                }
                go("new")
            }
            Intent.ACTION_VIEW -> {
                val u = i.data ?: return
                if (u.scheme != "drift") return
                val seg = u.pathSegments
                when (u.host) {
                    // Nothing happens before the user confirms the computer's name on the next screen.
                    "pair" -> { go("pair"); pairLink = u.toString() }
                    "task" -> if (seg.size == 2) { go("tasks"); go("task/${seg[0]}/${seg[1]}") }
                    "team" -> { go("team"); if (seg.size == 2) go("teamtask/${seg[0]}/${seg[1]}") }
                    "new" -> { go("tasks"); go("new") }
                    "tasks", "decisions", "settings" -> go(u.host!!)
                }
            }
        }
    }

    @Composable
    private fun Locked() = Column(Modifier.fillMaxSize(), Arrangement.spacedBy(14.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
        Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineMedium)
        Button(::unlock) { Text(stringResource(R.string.unlock)) }
    }

    /**
     * Whoever puts the keyboard away is done writing. A field that kept the focus would bring it up again after every
     * menu and every look at another app. Those take the window's focus first, so that writing goes on after them.
     */
    @OptIn(ExperimentalLayoutApi::class)
    @Composable
    private fun LeaveWithKeyboard() {
        val focus = LocalFocusManager.current
        val window = LocalWindowInfo.current
        val up = WindowInsets.isImeVisible
        var was by remember { mutableStateOf(false) }
        LaunchedEffect(up) { if (was && !up && window.isWindowFocused) focus.clearFocus(); was = up }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun Shell() {
        places = rememberSaveableStateHolder()
        val pcs by app.pcs.collectAsStateWithLifecycle()
        val team by app.team.state.collectAsStateWithLifecycle()
        val place = stack.lastOrNull() ?: "tasks"
        val tab = stack.first()
        val wide = LocalConfiguration.current.screenWidthDp >= 720
        // On a tablet or an open foldable the list stays beside what was picked from it.
        val split = wide && tab in listOf("tasks", "decisions") && pcs.isNotEmpty()
        val waiting = pcs.sumOf { it.state.snapshot.decisions.size }
        val news = team.notices.count { !it.read }
        BackHandler(stack.size > 1 || place != "tasks") { if (stack.size > 1) stack.removeAt(stack.lastIndex) else go("tasks") }
        // Coming back finds the tab, the text and the place in a list as they were; what was closed is forgotten.
        LaunchedEffect(stack.toList()) { visited.filter { it !in stack && it !in TABS }.forEach { places.removeState(it); visited -= it }; visited += stack }
        LaunchedEffect(pcs.map { it.pc.id to it.state.conn }) { pcs.filter { it.state.conn == Conn.Removed }.forEach { app.outgoing.forget(it.pc.id) }; forgetExcept(pcs.filter { it.state.conn != Conn.Removed }.map { it.pc.id }.toSet()) }
        val bar = remember { SnackbarHostState() }
        if (!place.startsWith("preview/")) LeaveWithKeyboard()
        LaunchedEffect(Unit) { messages.collectLatest { bar.showSnackbar(it, withDismissAction = true, duration = SnackbarDuration.Long) } }
        val icon: @Composable (String) -> Unit = { t ->
            val n = when (t) { "decisions" -> waiting; "team" -> news; else -> 0 }
            BadgedBox({ if (n > 0) Badge { Text(n.toString()) } }) { Icon(when (t) { "tasks" -> Icons.AutoMirrored.Filled.List; "decisions" -> Icons.Default.Notifications; "team" -> Icons.Default.Person; else -> Icons.Default.Settings }, null) }
        }
        val title: @Composable (String) -> String = { p -> stringResource(when (p.substringBefore('/')) { "tasks" -> R.string.tab_tasks; "decisions" -> R.string.tab_decisions; "team", "teamtask" -> R.string.tab_team; "settings" -> R.string.tab_settings; "new", "newissue" -> R.string.new_task; "issue" -> R.string.page_issues; "report" -> R.string.report_title; "pair" -> R.string.add_pc; "licenses" -> R.string.licenses; "usage" -> R.string.usage; "log" -> R.string.conversation; "changes" -> R.string.changes; "notes" -> R.string.notes; "preview" -> R.string.preview; else -> R.string.task }) }
        val navLabel: @Composable (String) -> Unit = { t ->
            Text(if (t == "decisions") stringResource(R.string.nav_decisions) else title(t),
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Row(Modifier.fillMaxSize()) {
            if (wide) NavigationRail(containerColor = MaterialTheme.colorScheme.surfaceContainerLow) { for (t in TABS) NavigationRailItem(tab == t, { go(t) }, { icon(t) }, label = { navLabel(t) }) }
            Scaffold(
                topBar = { if (!cramped()) TopAppBar({ val name = titles[place].takeIf { !split }; Text(name ?: title(if (split) tab else place), style = if (name != null) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis) }, navigationIcon = { if (stack.size > 1) IconButton({ stack.removeAt(stack.lastIndex) }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } }) },
                bottomBar = { if (!wide && stack.size == 1) NavigationBar { for (t in TABS) NavigationBarItem(tab == t, { go(t) }, { icon(t) }, label = { navLabel(t) }) } },
                snackbarHost = { SnackbarHost(bar) },
                floatingActionButton = { if (place == "tasks" && pcs.isNotEmpty()) ExtendedFloatingActionButton({ Text(stringResource(R.string.new_task), style = MaterialTheme.typography.titleSmall) }, { Icon(Icons.Default.Add, stringResource(R.string.new_task)) }, { go("new") }, shape = MaterialTheme.shapes.large, containerColor = AccentFill, contentColor = Color.White) },
            ) { pad ->
                Row(Modifier.fillMaxSize().padding(pad).consumeWindowInsets(pad)) {
                    if (split) {
                        Box(Modifier.width(360.dp)) { Place(tab, pcs, place) { p -> while (stack.size > 1) stack.removeAt(stack.lastIndex); go(p) } }
                        VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        Box(Modifier.weight(1f)) { if (stack.size > 1) Column {
                            if (!cramped()) Text(titles[place] ?: title(place), Modifier.padding(16.dp, 8.dp), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Box(Modifier.weight(1f)) { Place(place, pcs, place, ::go) }
                        } else Hint(stringResource(R.string.pick_task), Modifier.align(Alignment.Center)) }
                    } else {
                        // Deeper comes in from the right and goes back there; another tab only takes the place of the last.
                        val depth = stack.size
                        AnimatedContent(place to depth, Modifier.weight(1f), {
                            val (from, to) = initialState.second to targetState.second
                            if (from == to || initialState.first in TABS && targetState.first in TABS) fadeIn(tween(160)) togetherWith fadeOut(tween(90))
                            else { val way = if (to > from) 1 else -1; (slideInHorizontally(tween(240)) { way * it / 5 } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tween(200)) { -way * it / 8 } + fadeOut(tween(120))) }
                        }, contentKey = { it.first }, label = "place") { (at, _) -> Box(Modifier.fillMaxSize()) { Place(at, pcs, at, ::go) } }
                    }
                }
            }
        }
    }

    @Composable
    private fun Place(at: String, pcs: List<PcView>, selected: String, open: (String) -> Unit) = places.SaveableStateProvider(at) {
        val p = at.split("/")
        val pc = pcs.find { it.pc.id == p.getOrNull(1) }
        when (p[0]) {
            "tasks" -> TaskList(app, pcs, selected, open)
            "decisions" -> DecisionList(pcs, open)
            "team" -> TeamScreen(app, open)
            "teamtask" -> TeamTaskScreen(app, p[1], p[2], open)
            "settings" -> SettingsScreen(app, pcs, open)
            "licenses" -> LicensesScreen()
            "pair" -> key(pairLink) { PairScreen(app, pairLink) { go("tasks") } }
            "new" -> { val s = p.getOrNull(1).orEmpty(); val team by app.team.state.collectAsStateWithLifecycle(); NewTask(app, pcs, draft, s, team.spaces.find { it.id == s }?.tasks?.find { it.id == p.getOrNull(2) }, {
                // The outgoing screen can still receive its reply during the back animation.
                if (stack.lastOrNull() == at) { go("tasks"); go(it) }
            }, open) }
            else -> if (pc == null) Hint(stringResource(R.string.pc_gone), Modifier.padding(16.dp))
            // It has given this phone up: whatever page was open, what it had read goes with it.
            else if (pc.state.conn == Conn.Removed) Column(Modifier.padding(16.dp, 4.dp)) { StaleNote(pc) }
            else when (p[0]) {
                "task" -> TaskScreen(pc, p[2], open)
                "issue" -> IssueScreen(pc, Uri.decode(p[2]), open)
                "newissue" -> NewTask(app, listOf(pc), draft, "", null, { go("tasks"); go(it) }, open, Uri.decode(p[2]))
                "report" -> ReportScreen(pc, p[2]) { if (stack.size > 1 && stack.last() == at) stack.removeAt(stack.lastIndex) }
                "log" -> LogScreen(pc, p[2])
                "changes" -> ChangesScreen(pc, p[2])
                "usage" -> UsageScreen(pc, Uri.decode(p.getOrElse(2) { "" }))
                "preview" -> PreviewScreen(pc, p[2])
                "notes" -> NotesScreen(pc, Uri.decode(p[2]))
            }
        }
    }
}
