package app.drift.workspace

import app.drift.workspace.link.Flow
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
    private fun change(s: String) = json.parseToJsonElement(s).jsonObject

    @Test fun aStateEventOnlyChangesWhatItNames() {
        val a = Snapshot().with(change("""{"rows":[{"id":"a","updatedAt":1},{"id":"b","updatedAt":2}],"decisions":[{"id":"d"}],"folders":[{"path":"/x"}],"defaultProfile":"p"}"""), 10)
        val b = a.with(change("""{"rows":[{"id":"a","updatedAt":3,"title":"new"}],"gone":["b"]}"""), 20)
        assertEquals(listOf("a" to "new"), b.rows.map { it.id to it.title })
        assertEquals(1, b.decisions.size)
        assertEquals("p", b.defaultProfile)
        assertEquals(20L, b.at)
        assertEquals("an answered decision disappears", 0, b.with(change("""{"decisions":[]}"""), 30).decisions.size)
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
