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
  state?: StepState;
  plan?: { done: number; total: number; now?: string };
};

const firstLine = (s: string): string => s.split("\n").find((l) => l.trim())?.trim() ?? "";

export function liveOf(steps: readonly Step[], plan: readonly PlanItem[]): Live | undefined {
  const last = steps.at(-1);
  if (!last && !plan.length) return undefined;
  // What was said before the last request belongs to older work.
  let said: Step | undefined;
  let tool: Step | undefined;
  for (let i = steps.length - 1; i >= 0 && steps[i]!.kind !== "user" && !(said && tool); i--) {
    const s = steps[i]!;
    if (s.kind === "ai") said ??= s;
    else tool ??= s;
  }
  return {
    at: last?.at ?? 0,
    ...(said ? { said: firstLine(said.text).slice(0, 240) } : {}),
    ...(tool ? { tool: tool.tool, what: (tool.note || firstLine(tool.text)).slice(0, 200), state: tool.state } : {}),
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
