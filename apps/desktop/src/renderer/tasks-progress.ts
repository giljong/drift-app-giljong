/**
 * What an AI does and did: the "now" block, the merged history and the changed
 * files of a task, for the drawer. Read when it is looked at, and again when the
 * main process says that something new happened.
 */
import type { TasksBridge } from "../../electron/preload";
import type { TaskChanges } from "../../electron/tasks/git-tree";
import type { TaskView } from "../../electron/tasks/service";
import type { ActivityLog, Live } from "../shared/activity.js";
import type { Task } from "../shared/task-core.js";
import { diffLines } from "./git-detail.js";
import { getLocale, t } from "./i18n.js";
import { icons } from "./icons.js";
import { renderMarkdown } from "./markdown.js";
import { callLine, flowOf, helpersOf, liveLine, type FlowKind } from "./tasks-flow.js";
import { clockTime, elapsed, esc } from "./tasks-format.js";

const STEP = 80;
const CHANGES_MS = 5000;
const KINDS: Array<FlowKind | ""> = ["", "say", "do", "team"];
const ICON: Record<FlowKind, () => string> = { say: () => icons.message(12), do: () => icons.terminal(12), team: () => icons.users(12) };

/** Their record is there as soon as they begin. */
export const KEEPS_RECORD = new Set<string>(["claude", "codex"]);

/** "2 min ago" says better than a clock whether an AI is still at it. */
export function ago(at: number, now = Date.now()): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return t("task.flow.justNow");
  const f = new Intl.RelativeTimeFormat(getLocale() === "ko" ? "ko" : "en", { numeric: "auto" });
  return min < 60 ? f.format(-min, "minute") : min < 1440 ? f.format(-Math.round(min / 60), "hour") : f.format(-Math.round(min / 1440), "day");
}
const secondTime = (at: number): string =>
  new Date(at).toDateString() === new Date().toDateString()
    ? new Date(at).toLocaleTimeString(getLocale() === "ko" ? "ko-KR" : "en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
    : clockTime(at);

export function diffHtml(text: string, plainLines = false): string {
  const { lines, more } = plainLines
    ? { lines: text.split("\n").map((l) => ({ kind: l.startsWith("@@") ? "hunk" : l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : "ctx", text: l })), more: 0 }
    : diffLines(text, 1500);
  return `<pre class="tp-diff">${lines.map((l) => `<span class="git-diff-line is-${l.kind}">${esc(l.text) || " "}</span>`).join("")}${more ? `<span class="git-diff-note">${esc(t("git.diff.more", { n: String(more) }))}</span>` : ""}</pre>`;
}

export function mountProgress(deps: {
  api: TasksBridge;
  host: HTMLElement;
  task: (id: string) => TaskView | undefined;
  family: (rootId: string) => TaskView[];
  nameOf: (x: Task) => string;
  projectName: (dir: string) => string;
  live: (id: string) => Live | undefined;
  redraw: () => void;
  openFile: (path: string) => void;
}) {
  const logs = new Map<string, ActivityLog>();
  const changes = new Map<string, { at: number; r: TaskChanges | { error: string } }>();
  const diffs = new Map<string, string>();
  const open = new Set<string>();
  let only: FlowKind | "" = "";
  let shown = STEP;

  // ── now ─────────────────────────────────────────────────────────────────

  /** What is going on, with the AI's own checklist when it keeps one. */
  function nowHtml(x: TaskView): string {
    const l = deps.live(x.id);
    const works = x.session === "working";
    // The AI team stands right below while parts are given away; a review would hide under the result.
    const helpers = works || x.status !== "checking" ? [] : helpersOf(x, deps.family(x.rootId));
    if (helpers.length) {
      return `<section class="tk-sec tp-now"><h3>${esc(t("task.flow.now"))}</h3>${helpers.map((h) => `<p class="tp-run"><i class="tk-dot tk-work"></i><span><b>${esc(deps.nameOf(h as Task))}</b><br />${esc(liveLine(h as Task, deps.live(h.id)) || t("task.session.working"))}</span></p>`).join("")}</section>`;
    }
    if (!l || (!works && x.status !== "running" && x.status !== "checking")) return "";
    const log = logs.get(x.id);
    // A call the AI has already spoken about is history; its record has it.
    const call = l.tool && (l.state === "run" || !l.spoke) ? callLine(x, l) : "";
    const tone = l.state === "fail" ? "bad" : l.state === "run" && works ? "work" : "rest";
    const plan = log?.plan ?? [];
    return `<section class="tk-sec tp-now"><h3>${esc(t("task.flow.now"))}</h3>
      ${l.said ? `<p>${esc(l.said)}</p>` : ""}
      ${call ? `<p class="tp-run is-${tone}"><i class="tk-dot tk-${tone}"></i><span>${esc(call)}</span></p>` : ""}
      ${plan.length ? `<ol class="tp-plan" aria-label="${esc(t("task.flow.planOf"))}">${plan.map((p) => `<li class="is-${p.state}">${p.state === "done" ? icons.check(11) : `<i></i>`}<span>${esc(p.text)}</span></li>`).join("")}</ol>` : ""}
      ${l.at ? `<p class="tk-hint">${esc(t("task.flow.last", { time: ago(l.at) }))}</p>` : ""}</section>`;
  }

  // ── history ─────────────────────────────────────────────────────────────

  function flowHtml(x: TaskView): string {
    const log = logs.get(x.id);
    const all = flowOf(x as Task, deps.family(x.rootId) as Task[], log ?? { steps: [] }, deps.nameOf, deps.projectName).reverse();
    const items = only ? all.filter((i) => i.kind === only) : all;
    const none = !log ? "" : log.source === "none" && x.sessions.length && !KEEPS_RECORD.has(x.agent) ? t("task.flow.noRecord") : log.source === "calls" ? t("task.flow.callsOnly") : "";
    const row = (i: (typeof items)[number]): string => {
      const line = `<time title="${esc(clockTime(i.at))}">${i.at ? esc(secondTime(i.at)) : ""}</time>${ICON[i.kind]()}<span class="tp-what">${i.who ? `<em>${esc(i.who)}</em> ` : ""}${esc(i.title)}</span>${i.state === "fail" ? `<b class="tk-tone-bad">${esc(t("task.flow.failed"))}</b>` : i.state === "run" && x.session === "working" ? `<b class="tk-tone-work">${esc(t("task.flow.running"))}</b>` : i.ms !== undefined && i.ms >= 1000 ? `<small>${esc(elapsed(i.ms))}</small>` : ""}`;
      const body = i.body ? (i.md ? `<div class="msg-body md">${renderMarkdown(i.body)}</div>` : i.diff ? diffHtml(i.body, true) : `<pre>${esc(i.body)}</pre>`) : "";
      return `<li class="is-${i.kind}">${body ? `<details data-tp="${esc(i.key)}"${open.has(i.key) ? " open" : ""}><summary>${line}<i class="tp-more">${icons.chevronRight(12)}</i></summary>${body}</details>` : `<div>${line}</div>`}</li>`;
    };
    return `<div class="tp-tools"><div class="ib-seg" role="radiogroup" aria-label="${esc(t("task.flow.show"))}">${KINDS.map((k) => `<button type="button" role="radio" aria-checked="${k === only}" class="${k === only ? "on" : ""}" data-tp-only="${k}">${esc(t(`task.flow.kind.${k || "all"}`))}</button>`).join("")}</div></div>
      ${none ? `<p class="tk-hint">${esc(none)}</p>` : ""}
      ${items.length ? `<ol class="tp-flow">${items.slice(0, shown).map(row).join("")}</ol>` : `<p class="tk-hint">${esc(t(log ? "task.flow.empty" : "task.flow.loading"))}</p>`}
      ${items.length > shown ? `<button type="button" class="ghost tk-btn" data-tp-more>${esc(t("task.flow.more", { n: String(items.length - shown) }))}</button>` : ""}`;
  }

  // ── changed files ───────────────────────────────────────────────────────

  function changesHtml(x: TaskView): string {
    const c = changes.get(x.id)?.r;
    if (!c) return `<p class="tk-hint">${esc(t("task.flow.loading"))}</p>`;
    if ("error" in c) return `<p class="tk-hint">${esc(t(c.error === "folder_gone" ? "task.reason.folder_gone" : "task.changes.noBase"))}</p>`;
    if (!c.files.length) return `<p class="tk-hint">${esc(t("task.changes.none"))}</p>`;
    const sum = (k: "added" | "removed"): number => c.files.reduce((n, f) => n + (f[k] ?? 0), 0);
    return `<p class="tk-hint">${esc(t(x.id === x.rootId ? "task.changes.since" : "task.changes.part", { n: String(c.files.length + c.more) }))}${c.files.some((f) => f.added !== undefined) ? ` <span class="tp-add">+${sum("added")}</span> <span class="tp-del">−${sum("removed")}</span>` : ""}</p>
      <ul class="tp-files">${c.files.map((f) => {
        const key = `${x.id}|${f.path}`;
        const d = diffs.get(key);
        const cut = f.path.lastIndexOf("/") + 1;
        return `<li><details data-tp-file="${esc(f.path)}"${open.has(key) ? " open" : ""}><summary><span class="tp-kind is-${f.kind}" title="${esc(t(`task.changes.${f.kind}`))}">${f.kind === "new" ? "A" : f.kind === "gone" ? "D" : "M"}</span><span class="tp-path"><small>${esc(f.path.slice(0, cut))}</small>${esc(f.path.slice(cut))}</span>${f.added === undefined ? "" : `<span class="tp-add">+${f.added}</span><span class="tp-del">−${f.removed ?? 0}</span>`}<i class="tp-more">${icons.chevronRight(12)}</i></summary>
          ${f.before ? `<p class="tk-hint">${esc(t("task.changes.before"))}</p>` : ""}${d ?? `<p class="tk-hint">${esc(t("task.flow.loading"))}</p>`}
          ${f.kind === "gone" ? "" : `<button type="button" class="ghost tk-btn" data-tp-open="${esc(f.path)}">${esc(t("task.changes.open"))}</button>`}</details></li>`;
      }).join("")}</ul>
      ${c.more ? `<p class="tk-hint">${esc(t("task.changes.more", { n: String(c.more) }))}</p>` : ""}`;
  }

  async function loadDiff(id: string, file: string): Promise<void> {
    const key = `${id}|${file}`;
    const r = await deps.api.changeDiff(id, file);
    diffs.set(key, "error" in r ? `<p class="tk-hint">${esc(t(`task.changes.error.${["no_before", "gone", "binary"].includes(r.error) ? r.error : "other"}`))}</p>` : diffHtml(r.diff));
    deps.redraw();
  }

  async function loadLog(id: string): Promise<void> {
    const r = await deps.api.activity(id).catch(() => null);
    if (!r) return;
    logs.set(id, r);
    deps.redraw();
  }
  async function loadChanges(id: string): Promise<void> {
    const old = changes.get(id);
    if (old) old.at = Date.now();
    const r = await deps.api.changes(id).catch(() => ({ error: "no_base" }));
    changes.set(id, { at: Date.now(), r });
    diffs.forEach((_v, k) => { if (k.startsWith(`${id}|`) && !open.has(k)) diffs.delete(k); });
    deps.redraw();
    for (const k of open) if (k.startsWith(`${id}|`)) void loadDiff(id, k.slice(id.length + 1));
  }

  deps.host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-tp-only], [data-tp-more], [data-tp-open]");
    if (!el) return;
    e.stopPropagation();
    if (el.dataset.tpOnly !== undefined) {
      only = el.dataset.tpOnly as FlowKind | "";
      shown = STEP;
      deps.redraw();
    } else if (el.dataset.tpOpen) deps.openFile(el.dataset.tpOpen);
    else {
      shown += STEP * 2;
      deps.redraw();
    }
  });
  deps.host.addEventListener("toggle", (e) => {
    const el = e.target as HTMLDetailsElement;
    const id = deps.host.dataset.task ?? "";
    const file = el.dataset?.tpFile;
    const key = file ? `${id}|${file}` : el.dataset?.tp;
    if (!key) return;
    if (el.open) open.add(key);
    else open.delete(key);
    if (file && el.open && !diffs.has(key)) void loadDiff(id, file);
  }, true);

  return {
    nowHtml,
    flowHtml,
    changesHtml,
    /** The user opened this part, or something new happened while it is open. */
    load(id: string, tab: string, fresh = false): void {
      if (fresh) shown = STEP;
      if (tab === "changes") {
        const last = changes.get(id);
        if (fresh || !last || Date.now() - last.at > CHANGES_MS) void loadChanges(id);
      } else if (tab === "flow" || tab === "info") void loadLog(id);
    },
  };
}
