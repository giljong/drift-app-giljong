import path from "node:path";

/** Pure Claude Code hook helpers (no server / fs) so they can be unit tested. */

export type ClaudeAgentStatus =
  | "idle"
  | "running"
  | "waiting"
  | "done"
  | "error";

export function mapHookToStatus(eventName: string): ClaudeAgentStatus {
  const e = eventName.toLowerCase();
  if (e.includes("notification") || e.includes("permission") || e.includes("elicitation") || e.includes("needs_input")) {
    return "waiting";
  }
  if (e === "stopfailure") return "error";
  // AfterAgent: Gemini CLI's end of turn.
  if (e === "stop" || e === "sessionend" || e === "afteragent") return "done";
  if (e === "subagentstart" || e === "userpromptsubmit" || e === "sessionstart" || e === "pretooluse") {
    return "running";
  }
  if (e === "subagentstop" || e === "posttooluse") return "running";
  return "running";
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** File a PostToolUse edit hook touched, resolved against the hook's cwd. */
export function extractEditedFile(event: string, raw: unknown): string | undefined {
  if (event !== "PostToolUse" || !raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.tool_name !== "string" || !EDIT_TOOLS.has(o.tool_name)) return undefined;
  const input =
    o.tool_input && typeof o.tool_input === "object"
      ? (o.tool_input as Record<string, unknown>)
      : null;
  const p = input?.file_path ?? input?.notebook_path;
  if (typeof p !== "string" || !p.trim()) return undefined;
  const cwd = typeof o.cwd === "string" && o.cwd ? o.cwd : undefined;
  return path.isAbsolute(p) ? path.normalize(p) : cwd ? path.resolve(cwd, p) : undefined;
}

export function extractHookEvent(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "unknown";
  const o = raw as Record<string, unknown>;
  if (typeof o.hook_event_name === "string") return o.hook_event_name;
  if (typeof o.event === "string") return o.event;
  if (typeof o.type === "string") return o.type;
  return "unknown";
}

/**
 * A finished turn stays finished until real work starts again (a new prompt or
 * a tool call). Stray hooks that land after Stop — seen while background tasks
 * are still alive — must not relight the running border.
 */
export function isStrayHookAfterStop(
  prev: ClaudeAgentStatus | undefined,
  next: ClaudeAgentStatus,
  event: string
): boolean {
  const e = event.toLowerCase();
  return (
    (prev === "done" || prev === "error") &&
    next === "running" &&
    e !== "userpromptsubmit" &&
    e !== "pretooluse" &&
    // Gemini CLI's turn / tool start.
    e !== "beforeagent" &&
    // Cursor's turn start.
    e !== "beforesubmitprompt" &&
    e !== "beforetool"
  );
}

/**
 * Codex / Gemini cards: SessionStart fires as the CLI opens, before any prompt,
 * so it means "ready", not "working".
 */
export function mapAgentHookToStatus(eventName: string): ClaudeAgentStatus {
  if (eventName.toLowerCase() === "sessionstart") return "idle";
  return mapHookToStatus(eventName);
}
