/**
 * What an AI did, step by step, in the words and calls its own CLI recorded.
 * Nothing here is worked out by another AI, and thinking that a CLI keeps to
 * itself stays unknown.
 */

export type StepState = "run" | "ok" | "fail";
export type Step = {
  /** `user`: typed into the session, by the user or by Drift. */
  kind: "user" | "ai" | "tool";
  text: string;
  at?: number;
  tool?: string;
  state?: StepState;
  /** What the tool answered, or the lines an edit changed. The end is kept. */
  out?: string;
  /** The AI's own words about this call. */
  note?: string;
  ms?: number;
};

/** The checklist the AI keeps for itself. */
export type PlanItem = { text: string; state: "todo" | "doing" | "done" };

export type ActivityLog = {
  steps: Step[];
  plan: PlanItem[];
  /** `log`: read from the CLI's own record. `calls`: only what its hooks told. `none`: it tells nothing. */
  source: "log" | "calls" | "none";
};

/** The newest of it, for a card. */
export type Live = {
  at: number;
  /** The AI's last words. */
  said?: string;
  tool?: string;
  what?: string;
  /** The AI's own words about that call. */
  note?: string;
  state?: StepState;
  /** The words came after the call, so they are the newer of the two. */
  spoke?: boolean;
  plan?: { done: number; total: number; now?: string };
};

export const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const short = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
const firstLine = (s: string): string => s.split("\n").find((l) => l.trim())?.trim() ?? "";

export function liveOf(steps: readonly Step[], plan: readonly PlanItem[]): Live | undefined {
  const last = steps.at(-1);
  if (!last && !plan.length) return undefined;
  // What was said before the last request belongs to older work.
  let said: Step | undefined;
  let tool: Step | undefined;
  let spoke = false;
  for (let i = steps.length - 1; i >= 0 && steps[i]!.kind !== "user" && !(said && tool); i--) {
    const s = steps[i]!;
    if (s.kind === "ai") {
      spoke ||= !tool;
      said ??= s;
    } else if (!tool) {
      // Of calls made at once, the one that is still open is what goes on.
      tool = s;
      for (let k = i; k >= 0 && steps[k]!.kind === "tool"; k--) if (steps[k]!.state === "run") { tool = steps[k]!; break; }
    }
  }
  return {
    at: last?.at ?? 0,
    ...(said ? { said: short(firstLine(said.text), 240) } : {}),
    ...(tool ? { tool: tool.tool, what: short(oneLine(tool.text), 200), ...(tool.note ? { note: short(firstLine(tool.note), 200) } : {}), state: tool.state, ...(spoke ? { spoke } : {}) } : {}),
    ...(plan.length ? { plan: { done: plan.filter((p) => p.state === "done").length, total: plan.length, ...(plan.find((p) => p.state === "doing") ? { now: plan.find((p) => p.state === "doing")!.text.slice(0, 160) } : {}) } } : {}),
  };
}

export type ToolGroup = "read" | "edit" | "run" | "search" | "web" | "agent" | "other";
/** Tools of the different CLIs that do the same for a reader. */
export function toolGroup(tool = ""): ToolGroup {
  const t = tool.toLowerCase().replace(/^mcp__\w+?__/, "");
  if (/^(bash|shell|exec|exec_command|run_shell|run_terminal|terminal|command)/.test(t)) return "run";
  if (/^(edit|write|multiedit|notebookedit|apply_patch|replace|filechange|create_file|search_replace)/.test(t)) return "edit";
  if (/^(web|browser)/.test(t) || t === "fetch") return "web";
  if (/^(grep|glob|search|find|codebase)/.test(t)) return "search";
  if (/^(read|view|list|ls|open)/.test(t)) return "read";
  if (/^(agent|task)$/.test(t)) return "agent";
  return "other";
}
