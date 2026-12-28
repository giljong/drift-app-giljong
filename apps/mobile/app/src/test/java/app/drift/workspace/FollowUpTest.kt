package app.drift.workspace

import app.drift.workspace.link.*
import app.drift.workspace.ui.Instruction
import app.drift.workspace.ui.InstructionSend
import app.drift.workspace.ui.timingChoices
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.IOException

class FollowUpTest {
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
}
