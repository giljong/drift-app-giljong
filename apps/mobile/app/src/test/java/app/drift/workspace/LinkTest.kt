package app.drift.workspace

import app.drift.workspace.link.Alert
import app.drift.workspace.link.Conn
import app.drift.workspace.link.LinkError
import app.drift.workspace.link.Pairing
import app.drift.workspace.link.PairingLink
import app.drift.workspace.link.Pc
import app.drift.workspace.link.PcLink
import app.drift.workspace.link.Snapshot
import app.drift.workspace.link.base64Url
import app.drift.workspace.link.json
import app.drift.workspace.link.sha256
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import okhttp3.Protocol
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Collections
import java.util.concurrent.TimeUnit

/** The connection to a computer, against a server that speaks its protocol over TLS. */
class LinkTest {
    private val cert = HeldCertificate.Builder().ecdsa256().commonName("Drift").build()
    private val pin = base64Url(sha256(cert.certificate.encoded))
    private val server = MockWebServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    // The event stream and commands run on different dispatcher threads. Counts must iterate a snapshot.
    private val seen = java.util.concurrent.CopyOnWriteArrayList<Pair<String, String>>()
    @Volatile private var events: () -> MockResponse = { sse(HELLO, STATE) }
    @Volatile private var cmd: (Int) -> MockResponse = { MockResponse(body = """{"ok":true}""") }

    private fun sse(vararg e: String) = MockResponse.Builder().addHeader("Content-Type", "text/event-stream").chunkedBody(e.joinToString("") + ": \n\n".repeat(200), 40).throttleBody(400, 200, TimeUnit.MILLISECONDS).build()

    @Before fun up() {
        server.useHttps(HandshakeCertificates.Builder().heldCertificate(cert).build().sslSocketFactory())
        server.protocols = listOf(Protocol.HTTP_1_1)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.url.encodedPath
                val body = request.body?.utf8().orEmpty()
                seen += path to body
                return when (path) {
                    "/events" -> events()
                    "/cmd" -> cmd(seen.count { it.first == "/cmd" })
                    "/pair" -> MockResponse(body = """{"token":"abc.def","level":"answer","name":"Desk"}""")
                    else -> MockResponse(404, body = """{"error":"gone"}""")
                }
            }
        }
        server.start()
    }
    // The app's side first: a connection it opens while the server closes would stay, and the server waits for it.
    @After fun down() { runBlocking { scope.coroutineContext.job.cancelAndJoin() }; server.close() }

    private fun pc(p: String = pin, alertN: Long = -1) = Pc("1", "Desk", listOf("127.0.0.1:${server.port}"), p, "abc.def", alertN = alertN)
    private fun link(p: Pc = pc(), cached: Snapshot = Snapshot(), alerts: MutableList<Alert> = mutableListOf()) = PcLink(p, cached, scope, { _, _ -> }, { _, a -> alerts += a }).also { it.start() }
    private suspend fun PcLink.wait(c: Conn) = withTimeout(8000) { state.first { it.conn == c } }

    @Test fun followsTheComputer() = runBlocking {
        val old = json.decodeFromString<Snapshot>("""{"rows":[{"id":"gone-while-away","title":"x"}],"at":5}""")
        val l = link(cached = old)
        val s = l.wait(Conn.Online)
        assertEquals("the first state replaces what was kept", listOf("t1"), s.snapshot.rows.map { it.id })
        assertEquals("full", l.pc.level)
        assertEquals("old news is not told", 7L, l.pc.alertN)
        assertTrue(l.pc.addresses.contains("100.64.0.2:47830"))
    }

    @Test fun answersPings() = runBlocking {
        val l = link()
        l.wait(Conn.Online)
        withTimeout(5000) { while (seen.none { it.first == "/here" }) kotlinx.coroutines.delay(20) }
        assertEquals("a computer that does not know the answer is no reason to go offline", Conn.Online, l.state.value.conn)
    }

    @Test fun tellsEachAlertOnce() = runBlocking {
        val alerts = Collections.synchronizedList(mutableListOf<Alert>())
        events = { sse(HELLO, STATE, alert(3), alert(4), alert(4)) }
        val l = link(pc(alertN = 3), alerts = alerts)
        l.wait(Conn.Online)
        withTimeout(5000) { while (alerts.isEmpty()) kotlinx.coroutines.delay(20) }
        kotlinx.coroutines.delay(300)
        assertEquals(listOf(4L), alerts.map { it.n })
    }

    @Test fun anotherCertificateIsNeverTalkedTo() = runBlocking {
        val l = link(pc(p = base64Url(sha256(byteArrayOf(1)))))
        l.wait(Conn.OtherKey)
        assertTrue("no request, so no token, got through", seen.isEmpty())
    }

    @Test fun theSameComputerWithANewKeyTakesThePlaceOfTheOld() = runBlocking {
        events = { sse(HELLO.replace("\"alertN\":7", "\"alertN\":7,\"id\":\"h-1\""), STATE) }
        val l = link()
        l.wait(Conn.Online)
        assertEquals("an entry of an earlier version learns whose it is", "h-1", l.pc.host)
        val code = app.drift.workspace.link.PairingLink.parse("drift://pair?v=1&a=127.0.0.1:47830&p=${"k".repeat(43)}&c=${"c".repeat(22)}&n=Desk&i=h-1")!!
        val again = Pc("2", "Desk", code.addresses, code.pin, "x.y", host = code.host)
        assertTrue(again.replaces(l.pc))
        assertTrue("another computer stays", !again.copy(host = "h-2").replaces(l.pc))
        assertTrue("and so does one that was never told a name", !again.copy(host = "").replaces(l.pc.copy(host = "")))
    }

    @Test fun aRemovedPhoneStops() = runBlocking {
        events = { MockResponse(401, body = """{"error":"unknown_device"}""") }
        val l = link(cached = json.decodeFromString<Snapshot>("""{"rows":[{"id":"t1"}],"at":5}"""))
        assertTrue("nothing it knew is left", l.wait(Conn.Removed).snapshot.rows.isEmpty())
        kotlinx.coroutines.delay(2500)
        assertEquals(1, seen.size)
    }

    @Test fun otherVersionIsNamed() { runBlocking { events = { sse(HELLO.replace("\"v\":1", "\"v\":2")) }; link().wait(Conn.Outdated) } }

    @Test fun aLostAnswerIsAskedForWithTheSameId() = runBlocking {
        cmd = { n -> if (n == 1) MockResponse.Builder().onResponseStart(SocketEffect.CloseSocket()).build() else MockResponse(body = """{"ok":true,"id":"t9"}""") }
        val l = link()
        l.wait(Conn.Online)
        val r = l.command("create", mapOf("goal" to JsonPrimitive("x")))
        assertEquals("t9", r["id"]!!.jsonPrimitive.content)
        val ids = seen.filter { it.first == "/cmd" && it.second.isNotEmpty() }.map { json.parseToJsonElement(it.second).jsonObject["id"]!!.jsonPrimitive.content }
        assertTrue(ids.isNotEmpty())
        assertEquals("one command, one id", 1, ids.toSet().size)
    }

    @Test fun aRequestSaysWhenItWasMadeAndForWhichList() = runBlocking {
        events = { sse(HELLO.replace("\"alertN\":7", "\"alertN\":7,\"now\":500,\"ledger\":\"L\""), STATE) }
        cmd = { n -> MockResponse(body = if (n == 1) """{"error":"request_confirm","renew":true}""" else """{"ok":true}""") }
        val l = link()
        l.wait(Conn.Online)
        val args = mapOf("text" to JsonPrimitive("x"), "requestId" to JsonPrimitive("r-1"))
        assertTrue(assertThrows(LinkError::class.java) { runBlocking { l.command("instruct", args) } }.renew)
        l.command("instruct", args)
        l.command("instruct", args, app.drift.workspace.link.Stamp(5, 6, "old"))
        val stamps = seen.filter { it.first == "/cmd" }.map { json.parseToJsonElement(it.second).jsonObject["stamp"]!!.jsonObject }
        assertEquals(listOf("L", "L", "old"), stamps.map { it["ledger"]!!.jsonPrimitive.content })
        assertEquals("500", stamps[0]["hostSeen"]!!.jsonPrimitive.content)
        assertEquals("made once, however often it is sent", stamps[0]["createdAt"], stamps[1]["createdAt"])
        assertEquals("pressed again: still wanted", listOf(null, "true", null), stamps.map { it["confirmed"]?.jsonPrimitive?.content })
        assertEquals("5", stamps[2]["createdAt"]!!.jsonPrimitive.content)
    }

    @Test fun anOlderComputerGetsNoStamp() = runBlocking {
        val l = link()
        l.wait(Conn.Online)
        l.command("pause", emptyMap())
        assertNull(json.parseToJsonElement(seen.first { it.first == "/cmd" }.second).jsonObject["stamp"])
    }

    @Test fun aRefusalIsNotRepeated() = runBlocking {
        cmd = { MockResponse(403, body = """{"error":"level"}""") }
        val l = link()
        l.wait(Conn.Online)
        val e = assertThrows(LinkError::class.java) { runBlocking { l.command("create", emptyMap()) } }
        assertEquals("level", e.code)
        assertEquals(1, seen.count { it.first == "/cmd" })
    }

    @Test fun theReasonInWordsIsKept() = runBlocking {
        cmd = { MockResponse(body = """{"error":"worktree:dirty","say":"Not committed yet"}""") }
        val l = link()
        l.wait(Conn.Online)
        val e = assertThrows(LinkError::class.java) { runBlocking { l.command("act", emptyMap()) } }
        assertEquals("Not committed yet", e.said)
    }

    @Test fun withoutConnectionNothingIsSentOrKept() = runBlocking {
        val l = link()
        l.wait(Conn.Online)
        l.stop()
        assertEquals(Conn.Offline, l.state.value.conn)
        assertEquals("what was read stays", 1, l.state.value.snapshot.rows.size)
        assertEquals("offline", assertThrows(LinkError::class.java) { runBlocking { l.command("pause", emptyMap()) } }.code)
        assertEquals(0, seen.count { it.first == "/cmd" })
    }

    @Test fun anotherNetworkMeansAnotherConnectionAtOnce() = runBlocking {
        val l = link()
        l.wait(Conn.Online)
        l.renew()
        withTimeout(4000) { while (seen.count { it.first == "/events" } < 2) kotlinx.coroutines.delay(20) }
        l.wait(Conn.Online)
        Unit
    }

    @Test fun pairs() = runBlocking {
        val at = PairingLink(listOf("127.0.0.1:1", "127.0.0.1:${server.port}"), pin, "c".repeat(20), "Desk")
        val p = Pairing(at, "Phone").run()
        assertEquals("abc.def", p.token)
        assertEquals("answer", p.level)
        assertEquals("the address that worked comes first", "127.0.0.1:${server.port}", p.addresses[0])
    }

    @Test fun checkNumberIsTheOneOfTheComputer() {
        // From: sha256("code:nonce").readUInt32BE(0) % 10000 in Node.
        assertEquals("7151", Pairing.checkNumber("abcdefghijklmnopqrst", "nonce-1"))
        assertEquals("6441", Pairing.checkNumber("abcdefghijklmnopqrst", "nonce-9"))
    }

    @Test fun readsOnlyRealCodes() {
        val ok = "drift://pair?v=1&a=192.168.0.5:47830,100.64.1.2:47830&p=$pin&c=${"c".repeat(20)}&n=Mein%20PC"
        assertEquals(PairingLink(listOf("192.168.0.5:47830", "100.64.1.2:47830"), pin, "c".repeat(20), "Mein PC"), PairingLink.parse(" $ok\n"))
        for (bad in listOf("", "https://pair?v=1", ok.replace("v=1", "v=2"), ok.replace(pin, "x"), ok.replace("192.168.0.5:47830,100.64.1.2:47830", "evil/path"), "drift://pair?v=1&a=%zz")) assertNull(bad, PairingLink.parse(bad))
    }

    companion object {
        private const val HELLO = "event: hello\ndata: {\"v\":1,\"name\":\"Desk\",\"level\":\"full\",\"addresses\":[\"100.64.0.2:47830\"],\"alertN\":7}\n\n"
        private const val STATE = "event: state\ndata: {\"rows\":[{\"id\":\"t1\",\"title\":\"One\",\"updatedAt\":5}],\"decisions\":[],\"new_field\":1}\n\n"
        private fun alert(n: Int) = "event: alert\ndata: {\"n\":$n,\"kind\":\"done\",\"title\":\"x\"}\n\n"
    }
}
