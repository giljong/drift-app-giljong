package app.drift.workspace.link

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Why a computer did not do what was asked; `code` is the computer's word, or one of this app. */
/** [said]: the reason in words, when the computer sent some. */
/** [renew]: it may have been done before, so it can only go out again as a new request. */
class LinkError(val code: String, val said: String = "", val renew: Boolean = false) : IOException(code)

/** When a request was made and for which computer's list (apps/desktop/src/shared/request-ledger.ts). The computer judges by it whether it is still wanted. */
@Serializable
data class Stamp(val createdAt: Long, val hostSeen: Long, val ledger: String, /** The user has just said again that they want it. */ val confirmed: Boolean = false)

enum class Conn { Connecting, Online, Offline, /** The computer does not know this phone any more. */ Removed, /** One of the two apps is too old. */ Outdated,
    /** What answers has another key than the one from the QR code. Nothing was sent to it. */ OtherKey }

data class PcState(val conn: Conn = Conn.Connecting, val snapshot: Snapshot = Snapshot(), val since: Long = 0)

internal class Incoming {
    private var fresh = true

    fun hello(pc: Pc, data: String): Pc {
        val h = json.decodeFromString<Hello>(data)
        if (h.v != PROTOCOL) throw LinkError("version")
        fresh = true
        return pc.copy(level = h.level, addresses = (h.addresses + pc.addresses).distinct().take(12),
            ledger = h.ledger, hostSeen = h.now, host = h.id.ifEmpty { pc.host },
            alertN = if (pc.alertN < 0 || pc.alertN > h.alertN) h.alertN else pc.alertN)
    }

    fun next(previous: Snapshot, data: String, at: Long): Snapshot {
        val base = if (fresh) Snapshot() else previous
        return base.with(json.parseToJsonElement(data).jsonObject, at).also { fresh = false }
    }

    fun alert(pc: Pc, data: String) = json.decodeFromString<Alert>(data).takeIf { it.n > pc.alertN }
}

/** Retries of a lost reply must carry exactly the same command ID and payload. */
internal suspend fun deliverCommand(cmd: String, args: Map<String, JsonElement>, kick: () -> Unit,
    stamp: Stamp? = null, now: () -> Long = System::currentTimeMillis, post: suspend (String) -> JsonObject): JsonObject {
    val body = buildJsonObject {
        put("id", JsonPrimitive(UUID.randomUUID().toString()))
        put("cmd", JsonPrimitive(cmd))
        put("args", JsonObject(args))
        if (stamp != null) put("stamp", buildJsonObject {
            put("createdAt", JsonPrimitive(stamp.createdAt))
            put("sentAt", JsonPrimitive(now()))
            put("hostSeen", JsonPrimitive(stamp.hostSeen))
            put("ledger", JsonPrimitive(stamp.ledger))
            if (stamp.confirmed) put("confirmed", JsonPrimitive(true))
        })
    }.toString()
    for (pause in longArrayOf(0, 1500, 4000)) {
        delay(pause)
        try {
            val r = post(body)
            r["error"]?.jsonPrimitive?.contentOrNull?.let { throw LinkError(it, r["say"]?.jsonPrimitive?.contentOrNull.orEmpty(), r["renew"]?.jsonPrimitive?.booleanOrNull == true) }
            return r
        } catch (e: LinkError) {
            throw e
        } catch (_: IOException) {
            kick()
        }
    }
    throw LinkError("no_answer")
}

/** The connection to one computer: follows its state and carries commands to it. */
class PcLink(
    pc: Pc,
    cached: Snapshot,
    private val scope: CoroutineScope,
    private val saved: (Pc, Snapshot?) -> Unit,
    private val onAlert: (Pc, Alert) -> Unit,
    private val hurried: () -> Boolean = { true },
    client: OkHttpClient = pinnedClient(pc.pin),
    private val now: () -> Long = System::currentTimeMillis,
) {
    @Volatile var pc: Pc = pc
        private set
    private val _state = MutableStateFlow(PcState(Conn.Connecting, cached, cached.at))
    val state: StateFlow<PcState> = _state
    private val http = client
    /** For commands: an answer may take a while, for example when files are copied. */
    private val slow = client.newBuilder().readTimeout(120, TimeUnit.SECONDS).build()
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private var job: Job? = null
    @Volatile private var good: String? = null
    @Volatile private var stream: Call? = null
    private val incoming = Incoming()

    fun start() {
        if (job?.isActive == true) return
        job = scope.launch(Dispatchers.IO) { follow() }
    }

    fun stop() {
        job?.cancel()
        job = null
        _state.update { if (it.conn == Conn.Online || it.conn == Conn.Connecting) it.copy(conn = Conn.Offline) else it }
    }

    /** The user is looking: do not wait for the next try. */
    fun kick() { wake.trySend(Unit) }

    /** The network is another one or gone. A connection over the old one says nothing for up to 40 seconds, so it is given up. */
    fun renew() {
        _state.update { if (it.conn == Conn.Online) it.copy(conn = Conn.Connecting) else it }
        stream?.cancel()
        kick()
    }

    fun change(f: (Pc) -> Pc) {
        pc = f(pc)
        saved(pc, null)
    }

    private fun url(address: String, path: String): HttpUrl.Builder = "https://$address/$path".toHttpUrlOrNull()?.newBuilder() ?: throw LinkError("address")
    private fun Request.Builder.signed() = header("Authorization", "Bearer ${pc.token}")
    private fun addresses(): List<String> = (listOfNotNull(good) + pc.addresses).distinct()

    private suspend fun follow() {
        var wait = 0
        while (true) {
            currentCoroutineContext().ensureActive()
            var reached = false
            var other = false
            for (a in addresses()) {
                try {
                    listen(a) { reached = true }
                } catch (e: LinkError) {
                    if (e.code == "unknown_device") {
                        // Perhaps the phone was lost and is in other hands: what it knew goes, too.
                        saved(pc, Snapshot())
                        _state.value = PcState(Conn.Removed, Snapshot(), now())
                        return
                    }
                    if (e.code == "version") return end(Conn.Outdated)
                } catch (e: IOException) {
                    if (otherKey(e)) other = true
                } catch (_: IllegalArgumentException) {
                    // Not what the computer says: something is wrong on the way, so try again.
                }
                currentCoroutineContext().ensureActive()
                if (reached) break
            }
            if (_state.value.conn == Conn.Online || !reached) _state.update { it.copy(conn = if (reached) Conn.Connecting else if (other) Conn.OtherKey else Conn.Offline) }
            wait = if (reached) 1 else (wait * 2).coerceIn(2, if (hurried()) 5 else 60)
            withTimeoutOrNull(wait * 1000L) { wake.receive() }
        }
    }

    private fun end(conn: Conn) = _state.update { it.copy(conn = conn) }

    private suspend fun listen(address: String, onOpen: () -> Unit) {
        val at = url(address, "events").addQueryParameter("after", pc.alertN.toString()).addQueryParameter("here", "1").build()
        val call = http.newCall(Request.Builder().url(at).signed().build())
        stream = call
        val guard = currentCoroutineContext().job.invokeOnCompletion { call.cancel() }
        try {
            call.execute().use { res ->
                if (!res.isSuccessful) throw LinkError(errorOf(res))
                good = address
                onOpen()
                val src = res.body.source()
                var type = ""
                while (true) {
                    val line = src.readUtf8Line() ?: break
                    currentCoroutineContext().ensureActive()
                    if (line.startsWith("event: ")) type = line.substring(7)
                    else if (line.startsWith("data: ")) take(type, line.substring(6))
                    else if (line.startsWith(":")) sayHere(address)
                }
            }
        } finally {
            guard.dispose()
            // A connection kept for later is as dead as this one when the network has changed.
            http.connectionPool.evictAll()
        }
    }

    /** Answers a ping: without it the computer cannot tell a phone out of reach from one with nothing to say. */
    private fun sayHere(address: String) {
        scope.launch(Dispatchers.IO) {
            runCatching { http.newCall(Request.Builder().url(url(address, "here").build()).signed().build()).execute().close() }
        }
    }

    private fun take(type: String, data: String) {
        when (type) {
            "hello" -> {
                change { incoming.hello(it, data) }
            }
            "state" -> {
                // A new connection starts from everything, the later events only say what changed.
                val next = incoming.next(_state.value.snapshot, data, now())
                _state.value = PcState(Conn.Online, next, now())
                saved(pc, next)
            }
            "alert" -> {
                val a = incoming.alert(pc, data) ?: return
                change { it.copy(alertN = a.n) }
                onAlert(pc, a)
            }
        }
    }

    private fun errorOf(res: Response): String =
        runCatching { json.parseToJsonElement(res.body.string()).jsonObject["error"]?.jsonPrimitive?.contentOrNull }.getOrNull() ?: if (res.code == 401) "unknown_device" else "http_${res.code}"

    private suspend fun <T> send(client: OkHttpClient, path: String, query: Map<String, String> = emptyMap(), body: RequestBody? = null, read: (Response) -> T): T = withContext(Dispatchers.IO) {
        val address = good ?: addresses().firstOrNull() ?: throw LinkError("offline")
        val at = url(address, path).apply { query.forEach { (k, v) -> addQueryParameter(k, v) } }.build()
        val call = client.newCall(Request.Builder().url(at).signed().apply { if (body != null) post(body) }.build())
        val guard = currentCoroutineContext().job.invokeOnCompletion { call.cancel() }
        try {
            call.execute().use { res ->
                if (!res.isSuccessful) throw LinkError(errorOf(res))
                read(res)
            }
        } catch (_: IllegalArgumentException) {
            throw LinkError("version")
        } finally {
            guard.dispose()
        }
    }

    private suspend inline fun <reified T> get(path: String, vararg q: Pair<String, String>): T =
        send(http, path, q.toMap()) { json.decodeFromString<T>(it.body.string()) }

    /** `sent`: instructions that got no answer; the task says which of them it has. */
    suspend fun task(id: String, sent: List<String> = emptyList()): TaskDetail = if (sent.isEmpty()) get("task", "id" to id) else get("task", "id" to id, "sent" to sent.takeLast(20).joinToString(","))
    suspend fun log(id: String): Flow = get("log", "id" to id)
    suspend fun changes(id: String): Changes = get("changes", "id" to id)
    suspend fun diff(id: String, path: String): Diff = get("diff", "id" to id, "path" to path)
    suspend fun notes(folder: String): Notes = get("memory", "folder" to folder)
    /** `scope`: the folder whose linked projects are meant, "" = what is assigned to the user. `folder`: the project on screen. */
    suspend fun issues(scope: String, folder: String, open: Boolean, text: String, more: String = "", fresh: Boolean = false): IssueRows =
        send(slow, "issues", mapOf("project" to folder, "scope" to if (scope.isEmpty()) "mine" else "project", "open" to if (open) "1" else "0", "text" to text, "more" to more, "fresh" to if (fresh) "1" else "0")) { json.decodeFromString<IssueRows>(it.body.string()) }
    suspend fun issue(uid: String, fresh: Boolean): IssueDetail = send(slow, "issue", mapOf("uid" to uid, "fresh" to if (fresh) "1" else "0")) { json.decodeFromString<IssueDetail>(it.body.string()) }
    /** What would be reported about a task; nothing is sent. */
    suspend fun report(task: String): ReportDraft = send(slow, "report", mapOf("id" to task)) { json.decodeFromString<ReportDraft>(it.body.string()) }
    /** Name or number under which the computer was last reached. */
    val host: String get() = (good ?: addresses().firstOrNull()).orEmpty().substringBeforeLast(':')
    /** Where the task's web page is; the address opens it once. */
    suspend fun preview(id: String): String = get<PreviewAt>("preview", "id" to id).let { "https://$host:${it.port}${it.path}" }
    /** Whether the page that was opened still works: not after the computer has been restarted. */
    suspend fun previewOpen(id: String): Boolean = get<PreviewOpen>("preview", "id" to id, "still" to "1").open
    /** What an AI is at, or what came out, in one project or ("") in all. `page`: sessions, results. */
    suspend fun space(page: String, project: String): List<Section> = get<Usage>("space", "page" to page, "project" to project).sections
    suspend fun usage(project: String): List<Section> = get<Usage>("usage", "project" to project).sections
    suspend fun download(task: String, ref: String, into: File) = send(slow, "file", mapOf("id" to task, "ref" to ref)) { res ->
        into.parentFile?.mkdirs()
        into.outputStream().use { res.body.byteStream().copyTo(it) }
    }
    suspend fun upload(name: String, body: RequestBody): String =
        send(slow, "upload", mapOf("name" to name), body) { json.parseToJsonElement(it.body.string()).jsonObject["id"]!!.jsonPrimitive.content }

    /** Tells the computer to forget this phone. Without a connection the user removes it there. */
    suspend fun leave() { runCatching { send(http, "leave", body = "{}".toRequestBody(JSON)) { } } }

    /** For a request made now; null for an older computer, which knows of no list. */
    fun stamp(): Stamp? = pc.ledger.ifEmpty { null }?.let { Stamp(now(), pc.hostSeen, it) }
    /** Requests with a number of their own that went out: with the same number again they are the same request, and the user has said again that they want it. */
    private val asked = java.util.concurrent.ConcurrentHashMap<String, Stamp>()

    /**
     * Sends one command. When the answer is lost it asks again with the same id, and the computer
     * does not do it twice. A command never waits in the phone for a later connection: by then it
     * may not be what the user wants any more. `made`: when the request was made, if that was not now.
     */
    suspend fun command(cmd: String, args: Map<String, JsonElement>, made: Stamp? = null): JsonObject {
        if (_state.value.conn != Conn.Online) throw LinkError("offline")
        val request = (args["requestId"] as? JsonPrimitive)?.contentOrNull
        val stamp = made ?: request?.let { asked[it]?.copy(confirmed = true) } ?: stamp()
        if (request != null && stamp != null) asked[request] = stamp
        val r = deliverCommand(cmd, args, ::kick, stamp, now) { body ->
            send(slow, "cmd", body = body.toRequestBody(JSON)) { json.parseToJsonElement(it.body.string()).jsonObject }
        }
        if (request != null) asked -= request
        return r
    }

    companion object {
        val JSON = "application/json".toMediaType()
    }
}
