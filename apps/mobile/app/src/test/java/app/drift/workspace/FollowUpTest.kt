package app.drift.workspace

import app.drift.workspace.link.*
import app.drift.workspace.ui.Instruction
import app.drift.workspace.ui.Draft
import app.drift.workspace.ui.InstructionSend
import app.drift.workspace.ui.Outgoing
import app.drift.workspace.ui.OutgoingBox
import app.drift.workspace.ui.SendState
import app.drift.workspace.ui.timingChoices
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.IOException

class FollowUpTest {
    @Test fun 첫전송을다시열면번호가같고원문을수정해도후속글은남는다() {
        val draft = Draft().apply { text = "첫 글" }
        val missing = File("absent-${java.util.UUID.randomUUID()}.txt")
        draft.files = listOf(missing)
        val id = draft.begin("pc", "/p", "ai", mapOf("mode" to "quick"))
        draft.next = "후속 글"
        val restored = Draft().apply {
            text = draft.text
            next = draft.next
            restoreAttempt(draft.saveAttempt())
        }
        assertEquals("quick", restored.pending?.options?.get("mode"))
        assertEquals(listOf(missing), restored.files)
        assertEquals(listOf(missing), restored.missingFiles())
        val target = restored.pending!!
        val profiles = listOf(Profile("ai"), Profile("other"))
        assertTrue(target.available(profiles, listOf(Folder("/p"))))
        assertFalse(target.available(profiles, listOf(Folder("/other"))))
        assertFalse(target.available(listOf(Profile("ai", ready = false), Profile("other")), listOf(Folder("/p"))))
        restored.files = emptyList()
        assertEquals(id, restored.begin("pc", "/p", "ai", emptyMap()))
        val switched = draft.begin("other-pc", "/p", "ai", mapOf("mode" to "quick"))
        assertNotEquals(id, switched)
        assertEquals("other-pc", draft.pending?.pc)
        assertEquals("후속 글", draft.next)
        restored.preparing = false
        restored.text += " 수정"
        val edited = restored.begin("pc", "/p", "ai", emptyMap())
        assertNotEquals(id, edited)
        assertEquals("", restored.finish(id))
        assertEquals("후속 글", restored.finish(edited))
        assertNull(restored.pending)
        assertEquals("", restored.next)
    }

    @Test fun 검수중에는예약과중단을구분하고일반단계와이전피시의선택을보존한다() {
        val modes = listOf(Choice("auto"), Choice("after"), Choice("now"))
        val task = TaskDetail(id = "T1", instructionModes = modes)
        assertEquals(modes, task.timingChoices())
        assertEquals(listOf("auto", "after"), task.copy(instructionReview = false).timingChoices().map { it.id })
        assertEquals(listOf("auto", "now"), task.copy(instructionReview = true).timingChoices().map { it.id })
        assertTrue(task.copy(instructionModes = emptyList()).timingChoices().isEmpty())
    }

    @Test fun 대기지시변경은번호와버전을포함하며첨부를재전송하지않는다() {
        val task = json.decodeFromString<TaskDetail>("""{"id":"T1","followUps":[{"id":"f","revision":3,"text":"요청","attachments":2}]}""")
        val item = task.followUps.single()
        assertEquals(2, item.attachments)
        for (mode in listOf("edit", "cancel")) {
            assertTrue(runCatching { Instruction(mode) }.isFailure)
            val change = Instruction(mode, item)
            assertEquals("""{"mode":"$mode","id":"f","revision":3}""", change.options().toString())
            val gate = InstructionSend()
            assertNull(gate.begin("수정", listOf(File("첨부")), change))
            val id = gate.begin("수정", emptyList(), change)
            assertNotNull(id)
            gate.finish(false)
            assertNotEquals(id, gate.begin("수정", emptyList(), Instruction(mode, item.copy(revision = 4))))
        }
    }

    @Test fun 조회와즉시전송이예약지시의재시도번호와첨부를바꾸지않는다() {
        val gate = InstructionSend()
        val files = listOf(File("첨부"))
        val after = Instruction("after")
        val id = gate.begin("작업", files, after)
        assertNotNull(id)
        assertNull(gate.begin("작업", files, after))
        gate.finish(false)
        assertNotNull(gate.begin("", emptyList(), Instruction("status")))
        gate.finish(true)
        assertEquals(0, gate.delivered)
        assertNotEquals(id, gate.begin("작업", files, Instruction("now")))
        gate.finish(false)
        assertEquals(id, gate.begin("작업", files, after))
        gate.finish(true, true)
        assertNotEquals(id, gate.begin("작업", files, after))
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test fun 응답을잃으면같은내용을간격을늘려다시보내고거절은반복하지않는다() = runTest {
        val times = mutableListOf<Long>()
        val bodies = mutableSetOf<String>()
        var reconnects = 0
        val args = mapOf("requestId" to JsonPrimitive("r"), "options" to Instruction("after").options(),
            "files" to JsonArray(listOf(JsonPrimitive("업로드번호"))))
        deliverCommand("instruct", args, { reconnects++ }) { body ->
            times.add(testScheduler.currentTime)
            bodies.add(body)
            delay(80)
            if (times.size < 3) throw IOException()
            JsonObject(mapOf("ok" to JsonPrimitive(true)))
        }
        assertEquals(listOf(0L, 1580L, 5660L), times)
        assertEquals(5740L, testScheduler.currentTime)
        assertEquals(2, reconnects)
        assertEquals(JsonObject(args), json.parseToJsonElement(bodies.single()).jsonObject["args"])
        var asked = 0
        val error = runCatching {
            deliverCommand("decide", args, { reconnects++ }) { asked++; json.parseToJsonElement("""{"error":"gone"}""").jsonObject }
        }.exceptionOrNull()
        assertEquals("gone", (error as LinkError).code)
        assertEquals(1, asked)
        assertEquals(2, reconnects)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test fun 오래된지시는사용자가다시눌러야가고기록이바뀌면새번호로만간다() = runTest {
        val sent = mutableListOf<Outgoing>()
        var refuse: LinkError? = LinkError("request_confirm")
        var clock = 1L
        var wall = 1_000L
        val box = OutgoingBox(this, emptyList(), { }, { it.message.orEmpty() }, stamp = { Stamp(clock, 7, "L$clock") }, now = { wall }) { sent += it; refuse?.let { e -> throw e } }
        box.add("지시", emptyList(), "auto")
        testScheduler.advanceUntilIdle()
        clock = 2
        refuse = LinkError("request_confirm", renew = true)
        box.retry(box.items.single().id)
        testScheduler.advanceUntilIdle()
        assertEquals("다시 눌러도 같은 요청", sent[0].id, sent[1].id)
        assertEquals(Stamp(1, 7, "L1", confirmed = true), sent[1].made)
        assertTrue(box.items.single().renew)
        refuse = LinkError("request_expired")
        box.retry(box.items.single().id)
        testScheduler.advanceUntilIdle()
        assertNotEquals(sent[1].id, sent[2].id)
        assertEquals(Stamp(2, 7, "L2"), sent[2].made)
        // Too old for good: only its words are left.
        box.retry(box.items.single().id)
        testScheduler.advanceUntilIdle()
        assertEquals(3, sent.size)
        assertEquals("지시", box.take(box.items.single().id)?.text)
        // Said again, but behind another one that failed: days later that no longer counts.
        val left = listOf(Outgoing("a", "앞", state = SendState.Failed, made = Stamp(1, 7, "L")), Outgoing("b", "뒤", state = SendState.Failed, made = Stamp(1, 7, "L")))
        val gone = mutableListOf<Outgoing>()
        val later = OutgoingBox(this, left, { }, { "" }, now = { wall }) { gone += it }
        later.retry("b")
        testScheduler.advanceUntilIdle()
        assertTrue(gone.isEmpty())
        wall += 5 * 24 * 3_600_000L
        later.retry("a")
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("a" to true, "b" to false), gone.map { it.id to it.made!!.confirmed })
    }

    @Test fun 새업무도작성시각을지니고기록이바뀌면새번호를받는다() {
        val draft = Draft().apply { text = "일" }
        val id = draft.begin("pc", "/p", "ai", emptyMap(), Stamp(1, 7, "L1"))
        assertEquals(false, draft.stampOf(id)?.confirmed)
        draft.tried(id)
        val again = Draft().apply { text = "일"; restoreAttempt(draft.saveAttempt()) }
        assertEquals(id, again.begin("pc", "/p", "ai", emptyMap(), Stamp(9, 9, "L9")))
        assertEquals(Stamp(1, 7, "L1", confirmed = true), again.stampOf(id))
        again.renew(id, Stamp(9, 9, "L9"))
        assertNotEquals(id, again.pending!!.id)
        assertEquals(Stamp(9, 9, "L9"), again.stampOf(again.pending!!.id))
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test fun 보낸지시는바로보이고순서대로가며실패는같은번호로만다시간다() = runTest {
        val kept = mutableListOf<List<Outgoing>>()
        val sent = mutableListOf<String>()
        var broken = false
        val box = OutgoingBox(this, emptyList(), { kept += it }, { it.message.orEmpty() }) { delay(100); if (broken) throw LinkError("no_answer"); sent += it.id }
        fun states() = box.items.map { it.text to it.state }
        assertEquals(false, box.add(" ", emptyList(), "auto"))
        box.add("하나", emptyList(), "auto"); box.add("둘", listOf(File("첨부")), "after")
        // Written down before anything has gone out.
        assertEquals(listOf("하나", "둘"), kept.last().map { it.text })
        testScheduler.advanceTimeBy(50)
        assertEquals(listOf("하나" to SendState.Sending, "둘" to SendState.Waiting), states())
        assertNull(box.take(box.items[0].id))
        testScheduler.advanceTimeBy(60)
        assertEquals(listOf("하나" to SendState.Accepted, "둘" to SendState.Sending), states())
        testScheduler.advanceTimeBy(100)
        broken = true
        box.add("셋", emptyList(), "auto")
        box.shown(box.acceptedIds())
        testScheduler.advanceUntilIdle()
        val failed = box.items.single()
        assertEquals(listOf("셋" to SendState.Failed), states())
        box.add("넷", emptyList(), "auto")
        testScheduler.advanceUntilIdle()
        assertEquals(SendState.Waiting, box.items.last().state)
        broken = false
        box.retry(failed.id); box.retry(failed.id)
        testScheduler.advanceUntilIdle()
        assertEquals(4, sent.size)
        assertEquals(failed.id, sent[2])
        assertEquals(4, sent.distinct().size)
        assertEquals(emptyList<Outgoing>(), kept.last())
        broken = true
        box.add("다섯", emptyList(), "auto")
        testScheduler.advanceUntilIdle()
        assertEquals("다섯", box.take(box.items.last().id)?.text)
        assertEquals(emptyList<Outgoing>(), kept.last())
        // Only the answer was lost: the task has it, and what stands behind it goes on.
        box.add("여섯", emptyList(), "auto"); box.add("일곱", emptyList(), "auto")
        testScheduler.advanceUntilIdle()
        broken = false
        box.arrived(setOf(box.items.first { it.state == SendState.Failed }.id))
        testScheduler.advanceUntilIdle()
        assertEquals(5, sent.size)
        assertEquals(emptyList<Outgoing>(), kept.last())
        // The computer is removed while something is on its way: its words are not written down again.
        broken = true
        box.add("여덟", emptyList(), "auto")
        box.close()
        val before = kept.size
        testScheduler.advanceUntilIdle()
        assertEquals(before, kept.size)
    }
}
