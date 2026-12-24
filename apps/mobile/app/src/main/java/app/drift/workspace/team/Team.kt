package app.drift.workspace.team

import app.drift.workspace.link.json
import app.drift.workspace.link.base64Url
import app.drift.workspace.link.sha256
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.net.URLDecoder
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.TimeUnit

/** The team server, spoken to directly (apps/server/src/protocol.ts). No computer has to be on. */
@Serializable data class OidcInfo(val label: String = "SSO")
@Serializable data class AuthInfo(val password: Boolean = true, val oidc: OidcInfo? = null)
@Serializable data class ServerInfo(val name: String = "", val version: String = "", val protocol: Int = 0, val auth: AuthInfo = AuthInfo())
@Serializable data class TeamUser(val id: String, val name: String = "", val email: String = "")
@Serializable data class Workspace(val id: String, val name: String = "", val seq: Long = 0)
@Serializable data class LoginResult(val token: String, val user: TeamUser, val workspaces: List<Workspace> = emptyList())
@Serializable data class Me(val user: TeamUser, val workspaces: List<Workspace> = emptyList())
@Serializable data class Actor(val userId: String = "", val agent: String? = null)
@Serializable data class Member(val id: String, val name: String = "", val active: Boolean = true)
@Serializable data class TeamProject(val id: String, val name: String = "", val archived: Boolean = false, val seq: Long = 0)
@Serializable data class TeamRun(val id: String, val userId: String = "", val agent: String = "", val state: String = "", val updatedAt: Long = 0)
@Serializable
data class TeamTask(
    val id: String, val number: Int = 0, val projectId: String? = null, val title: String = "", val body: String = "", val status: String = "todo",
    val requesterId: String = "", val assigneeId: String? = null, val run: TeamRun? = null, val version: Int = 0, val seq: Long = 0, val updatedAt: Long = 0,
)
@Serializable data class TeamFile(val id: String, val name: String = "", val size: Long = 0)
@Serializable data class TeamMessage(val id: String, val taskId: String? = null, val actor: Actor = Actor(), val text: String = "", val at: Long = 0, val seq: Long = 0)
@Serializable data class TeamResult(val id: String, val taskId: String = "", val actor: Actor = Actor(), val text: String = "", val files: List<TeamFile> = emptyList(), val at: Long = 0, val seq: Long = 0)
@Serializable
data class SyncPage(
    val workspace: Workspace, val reset: Boolean = false, val members: List<Member> = emptyList(), val projects: List<TeamProject> = emptyList(),
    val tasks: List<TeamTask> = emptyList(), val messages: List<TeamMessage> = emptyList(), val results: List<TeamResult> = emptyList(),
)
@Serializable data class TeamNotice(val id: String, val workspaceId: String = "", val taskId: String? = null, val kind: String = "", val actor: Actor = Actor(), val text: String = "", val at: Long = 0, val read: Boolean = false)

/** The session. The password is never kept. */
@Serializable data class TeamAccount(val url: String, val server: String = "", val token: String = "", val user: TeamUser? = null, val lastNotice: Long = 0)

data class Space(
    val id: String, val name: String, val seq: Long = 0, val members: List<Member> = emptyList(), val projects: List<TeamProject> = emptyList(),
    val tasks: List<TeamTask> = emptyList(), val messages: List<TeamMessage> = emptyList(), val results: List<TeamResult> = emptyList(),
) {
    fun nameOf(id: String?): String = members.find { it.id == id }?.name ?: "?"
    fun with(p: SyncPage): Space {
        if (!p.reset && p.workspace.seq < seq) return this
        val b = if (p.reset) Space(id, name) else this
        return Space(
            id, p.workspace.name, p.workspace.seq, p.members, merge(b.projects, p.projects, { it.id }, { it.seq }), merge(b.tasks, p.tasks, { it.id }, { it.seq }),
            merge(b.messages, p.messages, { it.id }, { it.seq }), merge(b.results, p.results, { it.id }, { it.seq }),
        )
    }
    private fun <T> merge(old: List<T>, new: List<T>, id: (T) -> String, seq: (T) -> Long): List<T> {
        if (new.isEmpty()) return old
        val all = old.associateByTo(LinkedHashMap(), id)
        for (x in new) if ((all[id(x)]?.let(seq) ?: -1) < seq(x)) all[id(x)] = x
        return all.values.sortedBy(seq)
    }
}

data class TeamState(val spaces: List<Space> = emptyList(), val notices: List<TeamNotice> = emptyList(), /** "" while the server answers. */ val problem: String = "", val syncedAt: Long = 0, val loading: Boolean = false)

class TeamFailure(val code: String) : IOException(code)

/** Same rule as on the computer: a password goes over plain http only inside the own network. */
fun cleanServerUrl(raw: String): String? {
    var s = raw.trim()
    if (s.isEmpty()) return null
    if (!s.contains("://")) s = (if (Regex("""^(localhost|[\d.]+)(:|/|$)""").containsMatchIn(s)) "http" else "https") + "://" + s
    val u = s.toHttpUrlOrNull() ?: return null
    if (u.username.isNotEmpty() || u.password.isNotEmpty() || (!u.isHttps && !isPrivateHost(u.host))) return null
    return u.newBuilder().query(null).fragment(null).build().toString().trimEnd('/').removeSuffix("/health").removeSuffix("/api")
}

fun isPrivateHost(host: String): Boolean {
    if (host == "localhost" || host == "::1" || Regex("^f[cd][0-9a-f]{2}:").containsMatchIn(host)) return true
    val p = host.split(".").map { it.toIntOrNull() ?: return false }
    if (p.size != 4) return false
    val (a, b) = p
    return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 100 && b in 64..127)
}

class Team(
    private val scope: CoroutineScope,
    private val account: () -> TeamAccount?,
    private val setAccount: (TeamAccount?) -> Unit,
    private val device: String,
    private val onNotice: (Space?, TeamNotice, String) -> Unit,
) {
    private val http = OkHttpClient.Builder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).followRedirects(false).build()
    private val _state = MutableStateFlow(TeamState())
    val state: StateFlow<TeamState> = _state
    private val one = Mutex()

    private suspend fun call(method: String, url: String, path: String, body: JsonObject? = null, token: String = ""): String = withContext(Dispatchers.IO) {
        val req = Request.Builder().url("$url$path").method(method, body?.toString()?.toRequestBody(TYPE) ?: if (method == "POST") "{}".toRequestBody(TYPE) else null)
            .apply { if (token.isNotEmpty()) header("Authorization", "Bearer $token") }.build()
        val c = http.newCall(req)
        val guard = currentCoroutineContext().job.invokeOnCompletion { c.cancel() }
        try {
            c.execute().use { r ->
                val text = r.body.string()
                if (!r.isSuccessful) throw TeamFailure(runCatching { json.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.contentOrNull }.getOrNull() ?: "server")
                text
            }
        } catch (e: TeamFailure) {
            throw e
        } catch (_: IOException) {
            throw TeamFailure("server")
        } finally {
            guard.dispose()
        }
    }
    private suspend fun mine(method: String, path: String, body: JsonObject? = null): String {
        val a = account() ?: throw TeamFailure("signed_out")
        return call(method, a.url, path, body, a.token)
    }
    private inline fun <reified T> read(s: String): T = try { json.decodeFromString<T>(s) } catch (_: Exception) { throw TeamFailure("not_drift") }
    private fun obj(vararg p: Pair<String, String?>) = JsonObject(p.associate { (k, v) -> k to (if (v == null) JsonNull else JsonPrimitive(v)) })

    suspend fun probe(raw: String): Pair<String, ServerInfo> {
        val url = cleanServerUrl(raw) ?: throw TeamFailure("bad_address")
        val info = read<ServerInfo>(call("GET", url, "/api/info"))
        if (info.protocol != 1) throw TeamFailure(if (info.protocol == 0) "not_drift" else "outdated")
        return url to info
    }

    private fun signedIn(url: String, info: ServerInfo, r: LoginResult) {
        setAccount(TeamAccount(url, info.name, r.token, r.user, System.currentTimeMillis()))
        _state.value = TeamState(r.workspaces.map { Space(it.id, it.name) })
        refresh()
    }
    suspend fun login(url: String, info: ServerInfo, email: String, password: String) =
        signedIn(url, info, read(call("POST", url, "/api/auth/login", obj("email" to email.trim(), "password" to password, "device" to device))))
    suspend fun join(url: String, info: ServerInfo, code: String, email: String, name: String, password: String) =
        signedIn(url, info, read(call("POST", url, "/api/auth/join", obj("code" to code.trim(), "email" to email.trim(), "name" to name.trim(), "password" to password, "device" to device))))

    /** Sign-in at the organisation: the browser comes back to this phone, and only to the sign-in started here. */
    suspend fun sso(url: String, info: ServerInfo, open: (String) -> Unit) {
        val random = SecureRandom()
        val verifier = base64Url(ByteArray(32).also(random::nextBytes))
        val state = base64Url(ByteArray(24).also(random::nextBytes))
        val code = withContext(Dispatchers.IO) {
            ServerSocket(0, 5, InetAddress.getByName("127.0.0.1")).use { server ->
                val start = obj("returnTo" to "http://127.0.0.1:${server.localPort}/team-login", "state" to state, "challenge" to base64Url(sha256(verifier.toByteArray())))
                val at = json.parseToJsonElement(call("POST", url, "/api/auth/oidc/start", start)).jsonObject["url"]!!.jsonPrimitive.content
                if (at.toHttpUrlOrNull() == null) throw TeamFailure("sso_failed")
                withContext(Dispatchers.Main) { open(at) }
                server.soTimeout = 1000
                val end = System.currentTimeMillis() + 5 * 60_000
                var found: String? = null
                while (found == null) {
                    if (System.currentTimeMillis() > end) throw TeamFailure("timeout")
                    currentCoroutineContext().job.let { if (!it.isActive) throw TeamFailure("cancelled") }
                    val s = try { runInterruptible { server.accept() } } catch (_: SocketTimeoutException) { continue }
                    s.use {
                        it.soTimeout = 5000
                        val line = runCatching { it.getInputStream().bufferedReader().readLine() }.getOrNull().orEmpty()
                        val q = ssoAnswer(line, state)
                        val text = if (q == null) "" else PAGE
                        it.getOutputStream().write("HTTP/1.1 ${if (q == null) "404 Not Found" else "200 OK"}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: ${text.toByteArray().size}\r\n\r\n$text".toByteArray())
                        if (q != null) found = q["code"] ?: throw TeamFailure(q["error"] ?: "sso_failed")
                    }
                }
                found!!
            }
        }
        signedIn(url, info, read(call("POST", url, "/api/auth/oidc/finish", obj("code" to code, "verifier" to verifier, "device" to device))))
    }

    fun signOut() {
        val a = account()
        setAccount(null)
        _state.value = TeamState()
        if (a != null) scope.launch { runCatching { call("POST", a.url, "/api/auth/logout", null, a.token) } }
    }

    fun refresh() { if (account() != null) scope.launch { sync() } }

    /** Loads what is new. Without the server everything read before stays readable, and the reason is shown. */
    suspend fun sync() = one.withLock {
        val a = account() ?: return@withLock
        _state.update { it.copy(loading = true) }
        try {
            val me = read<Me>(mine("GET", "/api/me"))
            val old = _state.value.spaces.associateBy { it.id }
            val spaces = me.workspaces.map { w ->
                val s = old[w.id] ?: Space(w.id, w.name)
                if (s.seq == w.seq && s.seq > 0) s else s.with(read<SyncPage>(mine("GET", "/api/workspaces/${w.id}/sync?since=${s.seq}")))
            }
            val notices = read<List<TeamNotice>>(mine("GET", "/api/notices"))
            if (account()?.token != a.token) return@withLock
            _state.value = TeamState(spaces, notices, "", System.currentTimeMillis())
            val fresh = notices.filter { !it.read && it.at > a.lastNotice }.sortedBy { it.at }
            if (fresh.isNotEmpty()) {
                setAccount(a.copy(lastNotice = fresh.last().at, user = me.user))
                for (n in fresh.takeLast(5)) { val s = spaces.find { it.id == n.workspaceId }; onNotice(s, n, s?.nameOf(n.actor.userId) ?: "") }
            }
        } catch (e: TeamFailure) {
            if (account()?.token == a.token) _state.update { it.copy(problem = e.code, loading = false) }
        }
    }

    private suspend fun write(method: String, path: String, body: JsonObject) {
        mine(method, path, body)
        sync()
    }
    suspend fun say(space: String, task: String?, text: String) = write("POST", "/api/workspaces/$space/messages", obj("id" to UUID.randomUUID().toString(), "taskId" to task, "text" to text))
    suspend fun create(space: String, title: String, body: String, project: String?, assignee: String?) =
        write("POST", "/api/workspaces/$space/tasks", obj("id" to UUID.randomUUID().toString(), "title" to title, "body" to body, "projectId" to project, "assigneeId" to assignee))
    /** Made from the version on screen: the server refuses it when somebody was faster. */
    suspend fun edit(space: String, t: TeamTask, vararg change: Pair<String, String?>) {
        val b = obj(*change).toMutableMap<String, JsonElement>()
        b["version"] = JsonPrimitive(t.version)
        try { write("PATCH", "/api/workspaces/$space/tasks/${t.id}", JsonObject(b)) } catch (e: TeamFailure) { if (e.code == "conflict") sync(); throw e }
    }
    suspend fun readNotices(ids: List<String>) {
        if (ids.isEmpty()) return
        mine("POST", "/api/notices/read", JsonObject(mapOf("ids" to kotlinx.serialization.json.JsonArray(ids.map(::JsonPrimitive)))))
        _state.update { s -> s.copy(notices = s.notices.map { if (it.id in ids) it.copy(read = true) else it }) }
    }
    suspend fun download(space: String, f: TeamFile, into: File) = withContext(Dispatchers.IO) {
        val a = account() ?: throw TeamFailure("signed_out")
        try {
            http.newBuilder().readTimeout(120, TimeUnit.SECONDS).build().newCall(Request.Builder().url("${a.url}/api/workspaces/$space/files/${f.id}").header("Authorization", "Bearer ${a.token}").build()).execute().use { r ->
                if (!r.isSuccessful) throw TeamFailure("not_found")
                into.parentFile?.mkdirs()
                into.outputStream().use { r.body.byteStream().copyTo(it) }
                Unit
            }
        } catch (e: TeamFailure) { throw e } catch (_: IOException) { throw TeamFailure("server") }
    }

    companion object {
        private val TYPE = "application/json".toMediaType()
        private const val PAGE = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Drift</title><p style='font:18px sans-serif;margin:20vh 2em;text-align:center'>Drift로 돌아가세요.<br>Go back to Drift."

        /** The query of the browser's return, or null when it is not the one waited for. */
        fun ssoAnswer(line: String, state: String): Map<String, String>? {
            val m = Regex("""^GET /team-login\?(\S*) HTTP/1\.[01]$""").find(line) ?: return null
            val q = m.groupValues[1].split("&").associate { it.substringBefore("=") to URLDecoder.decode(it.substringAfter("=", ""), "UTF-8") }
            return q.takeIf { it["state"] == state }
        }
    }
}
