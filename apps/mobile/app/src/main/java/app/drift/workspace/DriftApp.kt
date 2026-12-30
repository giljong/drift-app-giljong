package app.drift.workspace

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.provider.Settings.Global
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import app.drift.workspace.link.Alert
import app.drift.workspace.link.Conn
import app.drift.workspace.link.LinkError
import app.drift.workspace.link.Pc
import app.drift.workspace.link.PcLink
import app.drift.workspace.link.PcState
import app.drift.workspace.team.Team
import app.drift.workspace.ui.Instruction
import app.drift.workspace.ui.OutgoingBoxes
import app.drift.workspace.ui.errorText
import app.drift.workspace.ui.uploadAll
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import java.io.File

data class PcView(val pc: Pc, val state: PcState, val link: PcLink)

/** The one place that knows the computers and the team server; screens, notifications and the widget read from it. */
@OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
class DriftApp : Application(), DefaultLifecycleObserver {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    lateinit var store: Store
    lateinit var notices: Notices
    lateinit var team: Team
    val updates by lazy { Updates(this, scope) }
    val outgoing by lazy {
        OutgoingBoxes(getSharedPreferences("outgoing", MODE_PRIVATE), MainScope(), { getString(R.string.send_interrupted) }, { e -> (e as? LinkError)?.said?.ifEmpty { null } ?: getString(errorText(e)) }, { e -> (e as? LinkError)?.code in setOf("no_answer", "unknown_result", "save_failed") }, { pc -> _links.value.find { it.pc.id == pc }?.stamp() }) { pc, task, x ->
            val link = _links.value.find { it.pc.id == pc } ?: throw LinkError("unknown_device")
            link.command("instruct", mapOf("id" to JsonPrimitive(task), "text" to JsonPrimitive(x.text), "files" to link.uploadAll(x.files.map(::File)),
                "requestId" to JsonPrimitive(x.id), "options" to Instruction(x.mode).options()), x.made)
        }
    }
    private val _saved = MutableStateFlow(Saved())
    val saved: StateFlow<Saved> = _saved
    private val _links = MutableStateFlow<List<PcLink>>(emptyList())
    @Volatile var visible = false
        private set
    /** A PC that was lost: told once, after it stayed away for a while. */
    private val lost = HashSet<String>()
    private val snapshotAt = HashMap<String, Long>()

    val pcs: StateFlow<List<PcView>> by lazy {
        _links.flatMapLatest { links -> if (links.isEmpty()) flowOf(emptyList()) else combine(links.map { l -> l.state }) { states -> links.mapIndexed { i, l -> PcView(l.pc, states[i], l) } } }
            .stateIn(scope, SharingStarted.Eagerly, emptyList())
    }

    override fun onCreate() {
        super<Application>.onCreate()
        store = Store(this)
        _saved.value = store.load()
        notices = Notices(this)
        team = Team(scope, { _saved.value.team }, { a -> save { it.copy(team = a) } }, phoneName()) { space, n, who -> notices.team(space, n, who) }
        _links.value = _saved.value.pcs.map(::linkTo)
        ProcessLifecycleOwner.get().lifecycle.addObserver(this)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            /** The way out. Under a VPN such as Tailscale the network stays the same and only what it runs over changes. */
            private var way: Any? = null
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                val now = network to listOf(NetworkCapabilities.TRANSPORT_WIFI, NetworkCapabilities.TRANSPORT_CELLULAR, NetworkCapabilities.TRANSPORT_ETHERNET).filter(caps::hasTransport)
                if (now == way) return
                way = now
                _links.value.forEach { it.renew() }
                team.refresh()
            }
            override fun onLost(network: Network) { way = null; _links.value.forEach { it.renew() } }
        })
        scope.launch { pcs.debounce(400).collect { list -> notices.follow(list); DriftWidget.update(this@DriftApp, list); watchLost(list) } }
        scope.launch {
            while (true) {
                if (visible || _saved.value.settings.background) team.sync()
                delay(if (visible) 15_000 else 60_000)
            }
        }
        // Told once for each version; what to do about it is in the settings.
        scope.launch { updates.state.collect { u -> if (u is Update.There && u.at.version != _saved.value.settings.toldVersion) { settings { it.copy(toldVersion = u.at.version) }; notices.update(u.at.version) } } }
        apply()
    }

    fun phoneName(): String = (Global.getString(contentResolver, Global.DEVICE_NAME) ?: Build.MODEL).take(60)

    @Synchronized fun save(f: (Saved) -> Saved) {
        val next = f(_saved.value)
        if (next == _saved.value) return
        _saved.value = next
        store.save(next)
    }

    private fun linkTo(pc: Pc) = PcLink(pc, store.snapshot(pc.id), scope, ::keep, ::alert, { visible })
    private fun keep(pc: Pc, s: app.drift.workspace.link.Snapshot?) {
        if (_saved.value.pcs.none { it.id == pc.id }) return
        save { all -> all.copy(pcs = all.pcs.map { if (it.id == pc.id) pc else it }) }
        // Every event is a change; writing the whole picture down now and then is enough.
        val now = System.currentTimeMillis()
        if (s != null && (s.rows.isEmpty() || now - (snapshotAt[pc.id] ?: 0) > 5_000)) { snapshotAt[pc.id] = now; store.saveSnapshot(pc.id, s) }
    }

    /** Connected while somebody looks, and otherwise only if the user wants news with the app closed. */
    private fun apply() {
        val on = visible || _saved.value.settings.background
        _links.value.forEach { if (on) it.start() else it.stop() }
        LinkService.set(this, _saved.value.settings.background && (_links.value.isNotEmpty() || _saved.value.team != null))
    }
    fun settings(f: (Settings) -> Settings) { save { it.copy(settings = f(it.settings)) }; apply() }

    override fun onStart(owner: LifecycleOwner) { visible = true; apply(); _links.value.forEach { it.kick() }; team.refresh(); updates.check() }
    override fun onStop(owner: LifecycleOwner) {
        visible = false
        for (l in _links.value) store.saveSnapshot(l.pc.id, l.state.value.snapshot)
        apply()
    }

    fun add(pc: Pc) {
        // The same computer again: its old entry has an old token.
        val old = _saved.value.pcs.filter(pc::replaces)
        old.forEach { forget(it.id) }
        save { it.copy(pcs = it.pcs + pc) }
        _links.value += linkTo(pc)
        apply()
    }
    fun remove(id: String) {
        val l = _links.value.find { it.pc.id == id }
        scope.launch { l?.leave() }
        forget(id)
        apply()
    }
    private fun forget(id: String) {
        _links.value.find { it.pc.id == id }?.stop()
        _links.value = _links.value.filter { it.pc.id != id }
        save { s -> s.copy(pcs = s.pcs.filter { it.id != id }) }
        store.forget(id)
        outgoing.forget(id)
        notices.clear(id)
    }

    private fun alert(pc: Pc, a: Alert) {
        val s = _saved.value.settings
        if (a.kind !in s.off && a.folder !in pc.muted) notices.alert(pc, a, quiet = visible)
    }

    private suspend fun watchLost(list: List<PcView>) {
        for (p in list) when (p.state.conn) {
            Conn.Online -> if (lost.remove(p.pc.id)) notices.back(p.pc)
            Conn.Removed -> if (lost.add(p.pc.id)) { notices.clear(p.pc.id); notices.lost(p.pc, removed = true) }
            Conn.Offline, Conn.OtherKey -> if (p.pc.id !in lost && p.state.snapshot.rows.any { !it.finished } && p.state.since > 0) scope.launch {
                delay(5 * 60_000)
                val now = pcs.value.find { it.pc.id == p.pc.id } ?: return@launch
                if (now.state.conn in setOf(Conn.Offline, Conn.OtherKey) && System.currentTimeMillis() - now.state.since >= 5 * 60_000 && lost.add(p.pc.id) && !visible && "connection" !in _saved.value.settings.off) notices.lost(p.pc, removed = false)
            }
            else -> Unit
        }
    }
}
