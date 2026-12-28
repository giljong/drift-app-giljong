package app.drift.workspace.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.util.UUID

/** Shared by the task's buttons, including while the screen is recreated. */
class InstructionSend {
    private data class Draft(val text: String, val files: List<File>)
    private var pending: Draft? = null
    private var requestId = ""
    var busy by mutableStateOf(false)
        private set
    var delivered by mutableIntStateOf(0)
        private set

    fun begin(text: String, files: List<File>): String? {
        if (busy || (text.isBlank() && files.isEmpty())) return null
        val draft = Draft(text, files.toList())
        if (pending != draft) requestId = UUID.randomUUID().toString()
        pending = draft
        busy = true
        return requestId
    }

    fun finish(success: Boolean, clearComposer: Boolean = false) {
        if (success && clearComposer) delivered++
        if (success) pending = null
        busy = false
    }
}
