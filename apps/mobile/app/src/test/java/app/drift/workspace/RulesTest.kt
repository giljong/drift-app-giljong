package app.drift.workspace

import app.drift.workspace.link.Flow
import app.drift.workspace.link.Incoming
import app.drift.workspace.link.Pc
import app.drift.workspace.link.LinkError
import app.drift.workspace.link.deliverCommand
import app.drift.workspace.ui.InstructionSend
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import app.drift.workspace.link.Snapshot
import app.drift.workspace.link.json
import app.drift.workspace.team.Space
import app.drift.workspace.team.SyncPage
import app.drift.workspace.team.Team
import app.drift.workspace.team.cleanServerUrl
import app.drift.workspace.ui.Md
import app.drift.workspace.ui.parseMarkdown
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RulesTest {
    @Test fun 버튼과엔터를막고응답유실후재연결해도지시번호를유지한다() = runTest {
        val send = InstructionSend()
        val files = listOf(java.io.File("첨부"))
        val id = send.begin("원문", files)
        assertNotNull(id)
        assertEquals(true, send.busy)
        assertNull(send.begin("원문", files))
        assertNull(send.begin("다른 입력", emptyList()))
        val bodies = mutableListOf<String>()
        val args = mapOf("requestId" to JsonPrimitive(id), "text" to JsonPrimitive("원문"))
        val error = runCatching {
            deliverCommand("instruct", args, {}) {
                bodies += it
                throw java.io.IOException()
            }
        }.exceptionOrNull()
        assertEquals("no_answer", (error as LinkError).code)
        assertEquals(3, bodies.size)
        assertEquals(1, bodies.distinct().size)
        send.finish(false)
        val retry = send.begin("원문", files)
        assertEquals(id, retry)
        deliverCommand("instruct", args + ("requestId" to JsonPrimitive(retry)), {}) {
            assertEquals(JsonPrimitive(id), change(it)["args"]!!.jsonObject["requestId"])
            change("""{"ok":true}""")
        }
        assertEquals(0, send.delivered)
        send.finish(true, clearComposer = true)
        assertEquals(1, send.delivered)
        val next = send.begin("원문", files)
        assertNotEquals(id, next)
        send.finish(false)
        assertNotEquals(next, send.begin("원문", emptyList()))
    }

    private fun change(s: String) = json.parseToJsonElement(s).jsonObject

    @Test fun 재연결시이전승인을지우고새알림만받는다() {
        val feed = Incoming()
        val pc = Pc("1", "개인", listOf("old"), "pin", "test", alertN = 3)
        val hello = """{"v":1,"level":"answer","addresses":["new"],"alertN":5}"""
        val connected = feed.hello(pc, hello)
        assertEquals(listOf("new", "old"), connected.addresses)
        assertEquals("answer", connected.level)
        assertEquals(3L, connected.alertN)
        val first = feed.next(Snapshot(), """{"decisions":[{"id":"old"}],"rows":[{"id":"a"}]}""", 1)
        val partial = feed.next(first, """{"rows":[{"id":"b"}]}""", 2)
        assertEquals(2, partial.rows.size)
        assertEquals(1, partial.decisions.size)
        val next = feed.hello(connected, hello)
        val restored = feed.next(partial, """{"rows":[{"id":"b"}]}""", 3)
        assertEquals(listOf("b"), restored.rows.map { it.id })
        assertEquals(0, restored.decisions.size)
        val alert = feed.alert(next, """{"n":4}""")!!
        assertNull(feed.alert(next.copy(alertN = alert.n), """{"n":4}"""))
        for (cursor in listOf(-1L, 99L)) assertEquals(5L, feed.hello(pc.copy(alertN = cursor), hello).alertN)
    }

    @Test fun 응답유실시같은승인번호를보내고거절은반복하지않는다() = runTest {
        val bodies = mutableListOf<String>()
        var kicks = 0
        val args = mapOf("id" to JsonPrimitive("T1:approval:1"), "option" to JsonPrimitive("allow"))
        deliverCommand("decide", args, { kicks++ }) {
            bodies += it
            if (bodies.size == 1) throw java.io.IOException()
            change("""{"ok":true}""")
        }
        assertEquals(2, bodies.size)
        assertEquals(1, bodies.distinct().size)
        assertEquals(1, kicks)
        val error = runCatching {
            deliverCommand("decide", args, { kicks++ }) {
                bodies += it
                change("""{"error":"gone"}""")
            }
        }.exceptionOrNull()
        assertEquals("gone", (error as LinkError).code)
        assertEquals(3, bodies.size)
        assertEquals(1, kicks)
    }

    @Test fun 이전PC와복귀요약을주고받아도확인위치가남지않는다() {
        val old = Snapshot().with(change("""{"rows":[{"id":"a","finished":true}]}"""), 1)
        assertEquals("", old.rows.single().receipt)
        val fresh = old.with(change("""{"rows":[{"id":"a","brief":"done","receipt":"v1","finished":true}]}"""), 2)
        assertEquals("done", fresh.rows.single().brief)
        assertEquals("v1", fresh.rows.single().receipt)
        val read = fresh.with(change("""{"rows":[{"id":"a","finished":true}]}"""), 3)
        assertEquals("", read.rows.single().receipt)
        assertEquals("finished", read.rows.single().at)
    }

    @Test fun aStateEventOnlyChangesWhatItNames() {
        val a = Snapshot().with(change("""{"rows":[{"id":"a","updatedAt":1},{"id":"b","updatedAt":2}],"decisions":[{"id":"d"}],"folders":[{"path":"/x"}],"defaultProfile":"p"}"""), 10)
        val b = a.with(change("""{"rows":[{"id":"a","updatedAt":3,"title":"new"}],"gone":["b"]}"""), 20)
        assertEquals(listOf("a" to "new"), b.rows.map { it.id to it.title })
        assertEquals(1, b.decisions.size)
        assertEquals("p", b.defaultProfile)
        assertEquals(20L, b.at)
        assertEquals("an answered decision disappears", 0, b.with(change("""{"decisions":[]}"""), 30).decisions.size)
    }

    @Test fun onlyANewerCompleteReleaseOfThisAppCounts() {
        fun r(tag: String, v: String, draft: Boolean = false, sums: Boolean = true) = Releases.Release(tag, "n", draft, listOfNotNull(Releases.Asset("Drift-Mobile-$v.apk", 5), Releases.Asset("SHA256SUMS").takeIf { sums }, Releases.Asset("SHA256SUMS.sig")))
        val list = listOf(r("v9", "9.0.0"), r("workspace-a", "1.0.0-beta.10"), r("workspace-b", "1.0.0-beta.11"), r("workspace-c", "1.0.0-beta.12", draft = true), r("workspace-d", "1.0.0-beta.13", sums = false), r("workspace-/../x", "8.0.0"))
        assertEquals("1.0.0-beta.11", Releases.newest(list, "1.0.0-beta.9")?.version)
        assertNull(Releases.newest(list, "1.0.0-beta.11"))
        assertNull(Releases.newest(list, "1.0.0"))
    }

    @Test fun aChecksumCountsOnlyWithThePublishersSignature() {
        fun pair() = java.security.KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()
        val k = pair()
        val hash = "ab".repeat(32)
        val list = "$hash  Drift-Mobile-1.apk\n"
        fun sign(by: java.security.KeyPair) = java.util.Base64.getEncoder().encodeToString(java.security.Signature.getInstance("SHA256withECDSA").run { initSign(by.private); update(list.toByteArray()); sign() })
        val pub = java.util.Base64.getEncoder().encodeToString(k.public.encoded)
        assertEquals(hash, Releases.signedHash(list, sign(k), pub, "Drift-Mobile-1.apk"))
        assertNull(Releases.signedHash(list, sign(k), pub, "Drift-Mobile-2.apk"))
        assertNull(Releases.signedHash(list, sign(pair()), pub, "Drift-Mobile-1.apk"))
        assertNull(Releases.signedHash(list.replace("ab", "cd"), sign(k), pub, "Drift-Mobile-1.apk"))
    }

    @Test fun projectsComeFromTheComputerOrFromItsTasks() {
        val old = Snapshot().with(change("""{"rows":[{"id":"a","folder":"/x","project":"x","stage":"need"},{"id":"b","folder":"/x","project":"x","stage":"checking"},{"id":"c","folder":"/y","project":"y","archived":true}]}"""), 1)
        assertEquals(listOf("/x"), old.allProjects.map { it.dir })
        assertEquals(1 to 1, old.allProjects[0].let { it.need to it.working })
        val now = old.with(change("""{"projects":[{"dir":"/z","name":"Shop","working":2,"live":"Codex"}]}"""), 2)
        assertEquals("Shop", now.allProjects.single().name)
        assertEquals("a change of something else keeps them", 1, now.with(change("""{"rows":[]}"""), 3).projects.size)
    }

    @Test fun whatAnOlderComputerSendsOfASessionIsShownToo() {
        val f = json.decodeFromString<Flow>("""{"steps":[{"kind":"user","text":"Do it"},{"kind":"tool","text":"[Bash] ls"},{"kind":"ai","text":"Done.\n\nAll of it."}]}""")
        assertEquals(listOf("say", "do", "team"), f.lines.map { it.kind })
        assertEquals("Done." to "Done.\n\nAll of it.", f.lines[0].title to f.lines[0].body)
        assertEquals("", f.lines[1].body)
    }

    @Test fun aQuestionStaysUntilItIsAnswered() {
        val a = Asked()
        a.add("pc/t", 0)
        assertEquals("the list does not have it yet", emptyList<String>(), a.gone("pc/", emptySet(), 500))
        assertEquals(emptyList<String>(), a.gone("pc/", setOf("pc/t"), 900))
        assertEquals("another computer says nothing about it", emptyList<String>(), a.gone("other/", emptySet(), 950))
        assertEquals("answered", listOf("pc/t"), a.gone("pc/", emptySet(), 1000))
        a.add("pc/u", 0)
        assertEquals("answered before it was ever listed", listOf("pc/u"), a.gone("pc/", emptySet(), 20_000))
    }

    @Test fun plainHttpOnlyInsideTheOwnNetwork() {
        assertEquals("http://192.168.0.7:3900", cleanServerUrl("192.168.0.7:3900/"))
        assertEquals("https://drift.example.com", cleanServerUrl("drift.example.com/api"))
        assertEquals("http://100.100.1.1:3900", cleanServerUrl("http://100.100.1.1:3900/health"))
        for (bad in listOf("", "http://drift.example.com", "http://8.8.8.8:3900", "http://172.32.0.1", "https://a:b@drift.example.com", "ftp://192.168.0.1")) assertNull(bad, cleanServerUrl(bad))
    }

    @Test fun onlyTheSignInStartedHereIsAnswered() {
        assertEquals("c1", Team.ssoAnswer("GET /team-login?code=c1&state=s1 HTTP/1.1", "s1")!!["code"])
        assertNull(Team.ssoAnswer("GET /team-login?code=c1&state=other HTTP/1.1", "s1"))
        assertNull(Team.ssoAnswer("GET /favicon.ico HTTP/1.1", "s1"))
        assertNull(Team.ssoAnswer("POST /team-login?code=c1&state=s1 HTTP/1.1", "s1"))
    }

    @Test fun teamPagesMergeByNumber() {
        fun page(seq: Int, tasks: String, reset: Boolean = false) = json.decodeFromString<SyncPage>("""{"workspace":{"id":"w","name":"W","seq":$seq},"reset":$reset,"tasks":[$tasks]}""")
        val s = Space("w", "W").with(page(5, """{"id":"a","title":"1","seq":4},{"id":"b","title":"1","seq":5}""", true))
        val t = s.with(page(7, """{"id":"a","title":"2","seq":7}"""))
        assertEquals(mapOf("a" to "2", "b" to "1"), t.tasks.associate { it.id to it.title })
        assertEquals("an older page changes nothing", t, t.with(page(6, """{"id":"a","title":"old","seq":6}""")))
        assertEquals(1, t.with(page(2, """{"id":"c","seq":1}""", true)).tasks.size)
    }

    @Test fun markdown() {
        val m = parseMarkdown("# Title\nline 1\nline 2\n\n- a\n  1. b\n```ts\n# no heading\n```\n| a | b |\n|---|---|\n| 1 | 2 |\n---\n<!-- hidden -->end")
        assertEquals(
            listOf(Md.Heading(1, "Title"), Md.Para("line 1\nline 2"), Md.Item("•", 0, "a"), Md.Item("1.", 1, "b"), Md.CodeBlock("# no heading"), Md.CodeBlock("| a | b |\n| 1 | 2 |"), Md.Para("end")), m,
        )
    }

    @Test fun `a task is found by any of its words and sorted by what the computer says`() {
        val row = app.drift.workspace.link.TaskRow("T1", title = "쿠폰 적용 추가", who = "Codex", project = "shop-web")
        assertEquals(listOf(true, true, false), listOf("쿠폰 shop", "", "쿠폰 billing").map(row::matches))
        assertEquals(listOf("working", "need", "finished", "checking"), listOf(row, row.copy(waiting = 1), row.copy(finished = true), row.copy(waiting = 1, stage = "checking")).map { it.at })
    }
}
