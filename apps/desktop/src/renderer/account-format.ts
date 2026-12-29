/** How accounts are called, wherever they are shown. */
import { accountKey, type AccountState, type AiAccount } from "../shared/task-core.js";
import { t } from "./i18n.js";
import { dayTime } from "./tasks-format.js";

/** The user's name for it, else the address, else a number: two accounts never look the same. */
export function accountName(a: AiAccount, rows: readonly AiAccount[]): string {
  const same = rows.filter((x) => x.agent === a.agent);
  const plain = (x: AiAccount): string => x.label || x.email || "";
  const name = plain(a) || t("acc.nameless", { n: String(same.findIndex((x) => accountKey(x) === accountKey(a)) + 1) });
  const twins = same.filter((x) => plain(x) === name);
  if (twins.length < 2) return name;
  // One address with two plans: the plan tells them apart. Signed in twice with the same one: a number does.
  if (a.plan && twins.every((x) => x.plan !== a.plan || accountKey(x) === accountKey(a))) return `${name} (${planName(a)})`;
  const i = twins.findIndex((x) => accountKey(x) === accountKey(a));
  return i > 0 ? `${name} (${i + 1})` : name;
}

const PLAN_WORDS: Record<string, string> = { prolite: "Pro Lite", promax: "Pro Max", hc_consumption: "Enterprise" };
/** The plan as the tool named it. Nothing when it did not say. */
export function planName(a: Pick<AiAccount, "agent" | "plan">): string {
  if (!a.plan) return "";
  const word = PLAN_WORDS[a.plan.toLowerCase()] ?? a.plan.split(/[_\s]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return `${a.agent === "claude" ? "Claude" : "ChatGPT"} ${word}`;
}

/** "5h", "300m", "7d" → words. */
function windowName(name: string): string {
  const m = /^(\d+)([mhd])$/.exec(name);
  if (!m) return "";
  const min = Number(m[1]) * { m: 1, h: 60, d: 1440 }[m[2] as "m" | "h" | "d"];
  return min >= 1440 ? t("acc.window.d", { n: String(Math.round(min / 1440)) }) : t("acc.window.h", { n: String(Math.round(min / 60)) });
}

/** Which limit is the tightest one, and when it starts again. */
export function limitText(state: AccountState | undefined, resetsAt: number | undefined, now = Date.now()): string {
  const w = (state?.windows ?? []).filter((x) => !x.resetsAt || x.resetsAt > now).reduce<{ name: string; usedPercent: number } | undefined>((x, y) => (!x || y.usedPercent > x.usedPercent ? y : x), undefined);
  const window = state?.limitedUntil && state.limitedUntil > now ? "" : windowName(w?.name ?? "");
  const time = resetsAt ? dayTime(resetsAt, now) : "";
  return window && time ? t("acc.use.reset", { window, time }) : window ? t("acc.use.window", { window }) : time ? t("acc.use.resetOnly", { time }) : "";
}
