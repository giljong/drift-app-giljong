/** Task state → short labels and colours, shared by cards, list and drawer. */
import type { Task, TaskAgent } from "../shared/task-core.js";
import { getLocale, t } from "./i18n.js";

export const esc = (s: string): string =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export const agentName = (a: TaskAgent): string => ({ claude: "Claude Code", codex: "Codex", gemini: "Gemini", cursor: "Cursor" })[a];

export type Tone = "work" | "review" | "need" | "bad" | "ok" | "rest";

/** `need` = the user has to act; the only colour that asks for attention. */
export function statusTone(x: Pick<Task, "status" | "waitingFor" | "hold">): Tone {
  switch (x.status) {
    case "running":
    case "delegated":
      return "work";
    case "checking":
      return "review";
    case "waiting":
      return x.waitingFor === "peer" || x.hold?.auto ? "rest" : "need";
    case "failed":
    case "blocked":
      return "bad";
    case "done":
      return "ok";
    default:
      return "rest";
  }
}

export function statusText(x: Pick<Task, "status" | "waitingFor" | "statusReason" | "hold">): string {
  if (x.hold?.auto) return t("task.wait.reset");
  if (x.statusReason === "attention:start" || x.statusReason === "attention:submit") return t("task.wait.session");
  return x.status === "waiting" ? t(`task.wait.${x.waitingFor ?? "approval"}`) : t(`task.status.${x.status}`);
}

export function verdictTone(v: string): Tone {
  if (v === "pass" || v === "carried") return "ok";
  if (v === "fail") return "bad";
  if (v === "running") return "review";
  return v === "skipped" ? "rest" : "need";
}

/** Why the task is where it is, in words. Codes come from electron/tasks/engine.ts. */
export function reasonText(x: Pick<Task, "status" | "statusReason" | "role" | "waitingFor" | "hold">): string {
  if (x.status === "waiting" && x.waitingFor === "limit") {
    const at = x.hold?.resetsAt;
    return at ? t(x.hold?.auto ? "task.hold.auto" : "task.hold.reset", { time: clockTime(at) }) : t("task.hold.unknown");
  }
  if (x.status === "waiting" && x.waitingFor === "account") return t("task.hold.account", { text: x.hold?.text ?? "" });
  const r = x.statusReason;
  if (!r) return "";
  if (r.startsWith("dependency:")) return t("task.reason.dependency", { id: r.slice(11) });
  if (r.startsWith("attention:")) {
    const why = r.slice(10);
    return t(`task.reason.${why === "start" || why === "submit" ? why : "prompt"}`);
  }
  const key = `task.reason.${r === "files" && x.role === "lead" ? "filesRoot" : r}`;
  const s = /^[\w]+$/.test(r) ? t(key) : key;
  return s === key ? r : s;
}

export const clockTime = (at: number): string =>
  new Date(at).toLocaleString(getLocale() === "ko" ? "ko-KR" : "en-US", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });

/** One-line previews: an AI's Markdown marks are noise there. */
export const plain = (s: string): string => s.replace(/^#+\s+/gm, "").replace(/`+|\*\*/g, "");

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Time an AI really worked on this task. */
export function taskClock(x: Pick<Task, "activeMs" | "workingSince">, now = Date.now()): string {
  const ms = x.activeMs + (x.workingSince ? now - x.workingSince : 0);
  return ms > 0 ? elapsed(ms) : "";
}

export function shortPath(p: string, parts = 2): string {
  const seg = p.split(/[\\/]/).filter(Boolean);
  return seg.length <= parts ? p : `…/${seg.slice(-parts).join("/")}`;
}
