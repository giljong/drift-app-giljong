package app.drift.workspace.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.util.UUID
import app.drift.workspace.link.FollowUp
import app.drift.workspace.link.TaskDetail
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

data class Instruction(val mode: String = "auto", val target: FollowUp? = null) {
    init {
        require(if (mode == "edit" || mode == "cancel") target != null && target.id.isNotBlank()
                else mode in listOf("auto", "after", "now", "status") && target == null)
    }

    fun options() = buildJsonObject {
        put("mode", JsonPrimitive(mode))
        target?.let {
            put("id", JsonPrimitive(it.id))
            put("revision", JsonPrimitive(it.revision))
        }
    }
}

/** Older PCs don't send the review flag. Keep their original choices. */
internal fun TaskDetail.timingChoices() = instructionModes.filter { item ->
    when (instructionReview) {
        true -> item.id != "after"
        false -> item.id != "now"
        null -> true
    }
}

/** Shared by the task's buttons, including while the screen is recreated. */
class InstructionSend {
    private data class Draft(val text: String, val files: List<File>)
    private val retries = mutableMapOf<Instruction, Pair<Draft, String>>()
    private var active = Instruction()
    var mode by mutableStateOf("auto")
    var busy by mutableStateOf(false)
        private set
    var delivered by mutableIntStateOf(0)
        private set

    fun begin(text: String, files: List<File>, action: Instruction = Instruction()): String? {
        if (busy || (action.mode in listOf("status", "cancel", "edit") && files.isNotEmpty())) return null
        if (text.isBlank() && files.isEmpty() && action.mode !in listOf("status", "cancel")) return null
        val draft = Draft(text, files.toList())
        val requestId = retries[action]?.takeIf { it.first == draft }?.second ?: UUID.randomUUID().toString()
        retries[action] = draft to requestId
        active = action
        busy = true
        return requestId
    }

    /** What was sent under its number may have been done: the next try is a request of its own. */
    fun renew() { retries.remove(active) }

    fun finish(success: Boolean, clearComposer: Boolean = false) {
        if (success && clearComposer) delivered++
        if (success) retries.remove(active)
        if (success && clearComposer) mode = "auto"
        busy = false
    }
}
