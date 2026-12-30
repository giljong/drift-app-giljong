package app.drift.workspace.link

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

/**
 * What a computer sends (apps/desktop/electron/mobile/view.ts). Words, colours and order are made
 * there, so this app has no rules of its own about tasks.
 */
const val PROTOCOL = 1

val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

@Serializable data class Pill(val text: String = "", val tone: String = "rest")

@Serializable
data class TaskRow(
    val id: String, val title: String = "", val status: Pill = Pill(), val note: String = "", val who: String = "",
    val folder: String = "", val project: String = "", val done: Int = 0, val total: Int = 0, val waiting: Int = 0,
    val updatedAt: Long = 0, val workedMs: Long = 0, val workingSince: Long = 0,
    val finished: Boolean = false, val archived: Boolean = false, val team: String = "",
    val stage: String = "", val qa: Pill? = null, val files: Int = 0, val live: String = "", val pulse: Long = 0,
    val brief: String = "", val receipt: String = "",
    /** Its review waits for somebody, as the computer sees it. */
    val check: Boolean = false,
) {
    /** An older computer does not say where a task stands. */
    val at: String get() = stage.ifEmpty { if (waiting > 0) "need" else if (finished) "finished" else "working" }
    fun matches(words: String): Boolean = "$id $title $note $who $team $project".lowercase().let { all -> words.lowercase().split(' ').filter { it.isNotEmpty() }.all { it in all } }
}

/** `last`: the task that ended last, when nothing runs. */
@Serializable
data class ProjectRow(val dir: String, val name: String = "", val path: String = "", val need: Int = 0, val check: Int = 0, val working: Int = 0, val waiting: Int = 0, val live: String = "", val ask: String = "", val last: String = "")

/** In this order on the first screen: what needs the user, then what runs, then what waits. */
val STAGES = listOf("need", "working", "checking", "waiting")

@Serializable data class DecisionOption(val id: String, val label: String = "", val detail: String = "", val tone: String = "", val recommended: Boolean = false)

@Serializable
data class Decision(
    val id: String, val kind: String = "", val taskId: String = "", val rootId: String = "", val title: String = "", val task: String = "",
    val at: Long = 0, val line: String = "", val text: String = "", val code: String = "", val risks: String = "",
    val facts: List<List<String>> = emptyList(), val consent: String = "", val write: String = "", val note: String = "",
    val options: List<DecisionOption> = emptyList(),
)

@Serializable data class Profile(val id: String, val label: String = "", val ready: Boolean = true)
@Serializable data class Folder(val path: String, val name: String = "", val qa: String = "")
/** How a new task is handled; without choices it is a switch. */
@Serializable data class NewOption(val id: String, val label: String = "", val value: String = "", val choices: List<Choice> = emptyList())
@Serializable data class Note(val id: String, val kind: String = "", val text: String = "", val pinned: Boolean = false, val by: String = "")
/** An address of a private network such as Tailscale: it works wherever both devices are. */
fun isPrivateNet(address: String): Boolean = Regex("""100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\..*""").matches(address)
@Serializable data class PreviewOpen(val open: Boolean)
@Serializable data class PreviewAt(val port: Int, val path: String)
@Serializable data class Notes(val kinds: List<Choice> = emptyList(), val notes: List<Note> = emptyList())
@Serializable data class ActionView(val id: String, val label: String = "", val tone: String = "", val confirm: String = "", val hint: String = "")
@Serializable data class Choice(val id: String, val label: String = "", val hint: String = "")
@Serializable data class Parent(val id: String, val title: String = "")
@Serializable data class RowItem(val title: String = "", val sub: String = "", val pill: Pill? = null, val side: String = "", val open: String = "")
@Serializable data class FileItem(val name: String = "", val ref: String = "", val size: Long = 0, val image: Boolean = false)

/** One piece of a section; which fields are set depends on `t`. */
@Serializable
data class Block(
    val t: String, val text: String = "", val title: String = "", val id: String = "", val task: String = "", val channel: String = "",
    val taken: Boolean = false, val again: Boolean = false, val url: String = "",
    val items: List<JsonElement> = emptyList(), val rows: List<List<String>> = emptyList(), val files: List<String> = emptyList(), val blocks: List<Block> = emptyList(),
) {
    inline fun <reified T> itemsAs(): List<T> = items.mapNotNull { runCatching { json.decodeFromJsonElement<T>(it) }.getOrNull() }
}

@Serializable data class Section(val id: String, val title: String = "", val open: Boolean = true, val blocks: List<Block> = emptyList())

@Serializable data class Review(val line: String = "", val act: String = "", val title: String = "", val action: String = "recheck", val defects: List<String> = emptyList())

/** What a task waits for, when that is not the user, and the tasks in its way. */
@Serializable data class Wait(val line: String = "", val hint: String = "", val by: List<Blocker> = emptyList())
@Serializable data class Blocker(val id: String, val title: String = "", val sub: String = "", val pill: Pill = Pill())

@Serializable
data class FollowUp(val id: String, val revision: Int, val text: String, val attachments: Int = 0, val editable: Boolean = false)

@Serializable
data class TaskDetail(
    val followUps: List<FollowUp> = emptyList(), val activeFollowUp: FollowUp? = null,
    val instructionModes: List<Choice> = emptyList(), val reviewStart: Long = 0,
    val instructionState: String = "",
    val instructionReview: Boolean? = null,
    /** Which of the instructions this phone asked about the task has. */
    val arrived: List<String> = emptyList(),
    val id: String, val rootId: String = "", val parent: Parent? = null, val title: String = "", val status: Pill = Pill(), val who: String = "",
    val session: String = "", val workedMs: Long = 0, val workingSince: Long = 0, val updatedAt: Long = 0,
    val say: String = "", val need: String = "", val actions: List<ActionView> = emptyList(), val decisions: List<Decision> = emptyList(),
    val handoff: List<Choice> = emptyList(), val git: Boolean = false, val log: Boolean = false, val preview: Boolean = false, val sections: List<Section> = emptyList(),
    /** How it is worked on, and what can be chosen instead. */
    val mode: String = "", val modes: List<Choice> = emptyList(),
    val retryConditions: String = "",
    /** How it stands for each of these actions; goes back with them, so that an old screen decides nothing. */
    val stand: Map<String, String> = emptyMap(),
    /** An AI should look (again) at the result; said with the button for it. */
    val review: Review? = null,
    val wait: Wait? = null, val live: String = "", val plan: String = "", val crew: List<Blocker> = emptyList(),
)

@Serializable data class Step(val kind: String, val text: String = "")
/** One line of what happened. `kind`: say (the AI's words), do (what it ran or changed), team (between AIs, checks, state). */
@Serializable
data class FlowItem(
    val key: String = "", val at: Long = 0, val kind: String = "say", val who: String = "", val title: String = "", val body: String = "",
    val md: Boolean = false, val diff: Boolean = false, val state: String = "", val ms: Long = 0,
)
@Serializable data class PlanItem(val text: String = "", val state: String = "todo")
/** One piece of the conversation, oldest first; `copy`: what a copy of it holds, when that is more than `text`. */
@Serializable
data class ChatItem(
    val key: String = "", val at: Long = 0, val k: String = "ai", val title: String = "", val text: String = "", val tone: String = "", val copy: String = "",
    val rows: List<ChatStep> = emptyList(),
)
@Serializable data class ChatStep(val title: String = "", val state: String = "")
@Serializable
data class Flow(
    val items: List<FlowItem> = emptyList(), val plan: List<PlanItem> = emptyList(), val now: String = "", val at: Long = 0, val note: String = "",
    /** Null from an older computer. */
    val chat: List<ChatItem>? = null,
    /** All an older computer sends, oldest first. */
    val steps: List<Step> = emptyList(),
) {
    val lines: List<FlowItem> get() = items.ifEmpty {
        steps.mapIndexed { i, s ->
            val first = s.text.lineSequence().firstOrNull { it.isNotBlank() }.orEmpty().trim()
            FlowItem("$i", kind = if (s.kind == "tool") "do" else if (s.kind == "user") "team" else "say", title = first.take(240), body = if (s.text.trim() == first && first.length <= 240) "" else s.text, md = s.kind == "ai")
        }.reversed()
    }
}
@Serializable data class Change(val path: String, val status: String = "", val add: Int = 0, val del: Int = 0, val note: String = "")
@Serializable data class Changes(val repo: Boolean = false, val branch: String = "", val files: List<Change> = emptyList(), val note: String = "")
/** `note`: why there is nothing to compare, in words. */
@Serializable data class Diff(val diff: String = "", val truncated: Boolean = false, val note: String = "")
@Serializable data class Usage(val sections: List<Section> = emptyList())

/** Issues of other services, as the computer read them. `more`: what it needs to go on, not looked at here. */
@Serializable data class IssueRow(val uid: String, val key: String = "", val title: String = "", val sub: String = "", val pill: Pill = Pill(), val task: String = "")
@Serializable data class IssueRows(val items: List<IssueRow> = emptyList(), val more: String = "", val problems: List<String> = emptyList(), val linked: Boolean = false)
/** `problem`: why there is nothing to see, in words. `dir`: the folder its project belongs to. */
@Serializable
data class IssueDetail(
    val uid: String = "", val key: String = "", val title: String = "", val url: String = "", val task: String = "", val dir: String = "", val problem: String = "",
    val comments: Int = 0, val files: List<Choice> = emptyList(), val sections: List<Section> = emptyList(),
)
@Serializable
data class ReportDraft(
    val problem: String = "", val key: String = "", val text: String = "", val now: String = "", val nowName: String = "", val suggest: String = "",
    val states: List<Choice> = emptyList(), val last: String = "", val max: Int = 30_000, val sub: String = "",
)

@Serializable
data class Alert(val n: Long, val at: Long = 0, val kind: String = "", val taskId: String = "", val title: String = "", val text: String = "", val folder: String = "")

@Serializable data class Hello(val v: Int = 0, val name: String = "", val app: String = "", val level: String = "view", val addresses: List<String> = emptyList(), val alertN: Long = 0, val now: Long = 0,
    /** Its list of requests it has taken over; "" from an older computer. */ val ledger: String = "", /** Which computer this is, whatever key it has. */ val id: String = "")

/** What the phone last knew about a computer. Kept, so that it can be read without a connection. */
@Serializable
data class Snapshot(
    val rows: List<TaskRow> = emptyList(), val decisions: List<Decision> = emptyList(), val profiles: List<Profile> = emptyList(),
    val defaultProfile: String = "", val folders: List<Folder> = emptyList(), val options: List<NewOption> = emptyList(), val at: Long = 0,
    val projects: List<ProjectRow> = emptyList(),
    /** The computer is signed in to a service that work is kept in. */
    val issues: Boolean = false,
) {
    /** An older computer only says in which folder each task is. */
    val allProjects: List<ProjectRow> get() = projects.ifEmpty {
        rows.filter { !it.archived && it.folder.isNotEmpty() }.groupBy { it.folder }.map { (dir, x) ->
            ProjectRow(dir, x[0].project, need = x.count { it.at == "need" }, working = x.count { it.at == "working" || it.at == "checking" }, waiting = x.count { it.at == "waiting" })
        }
    }

    /** Adds what a `state` event says; fields it does not name are as before. */
    fun with(change: JsonObject, now: Long): Snapshot {
        val fresh = change["rows"]?.let { json.decodeFromJsonElement<List<TaskRow>>(it) }.orEmpty()
        val gone = change["gone"]?.let { json.decodeFromJsonElement<List<String>>(it) }.orEmpty().toSet()
        val ids = fresh.mapTo(HashSet()) { it.id }
        return copy(
            rows = (rows.filter { it.id !in ids && it.id !in gone } + fresh).sortedByDescending { it.updatedAt },
            decisions = change["decisions"]?.let { json.decodeFromJsonElement(it) } ?: decisions,
            profiles = change["profiles"]?.let { json.decodeFromJsonElement(it) } ?: profiles,
            defaultProfile = change["defaultProfile"]?.let { json.decodeFromJsonElement(it) } ?: defaultProfile,
            folders = change["folders"]?.let { json.decodeFromJsonElement(it) } ?: folders,
            options = change["options"]?.let { json.decodeFromJsonElement(it) } ?: options,
            projects = change["projects"]?.let { json.decodeFromJsonElement(it) } ?: projects,
            issues = change["issues"]?.let { json.decodeFromJsonElement(it) } ?: issues,
            at = now,
        )
    }
}

/** A computer this phone was added to. */
@Serializable
data class Pc(
    val id: String, val name: String, val addresses: List<String>, val pin: String, val token: String,
    val level: String = "view",
    /** Last alert seen; -1: none yet, and what happened before is not news. */
    val alertN: Long = -1,
    /** Folders whose tasks do not notify. */
    val muted: Set<String> = emptySet(),
    /** Its list of requests, and its clock when it was last heard. */
    val ledger: String = "", val hostSeen: Long = 0,
    /** The computer's own name for itself; stays when its key is another one. "": not told yet. */
    val host: String = "",
) {
    /** The entry this one takes the place of: the same computer, added again. */
    fun replaces(old: Pc): Boolean = old.pin == pin || (host.isNotEmpty() && old.host == host)
}
