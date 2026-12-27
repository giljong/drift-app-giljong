import { ago, clockTime } from "../../src/renderer/tasks-format.js";
import { accountOf, errorText, whoOfIssue } from "../../src/renderer/issues-format.js";
import { t } from "../../src/renderer/i18n.js";
import { passesByItself, refOf, SERVICE_CAN, SERVICE_NAMES, type Issue, type IssueRef } from "../../src/shared/issues";
import type { Task } from "../../src/shared/task-core";
import type { IssuesService } from "../issues/service";
import type { TaskView } from "../tasks/service";
import type { Reply, Upload } from "./server";
import type { Block, Pill, Section } from "./view";

/**
 * Work of other services on the phone. Accounts and tokens stay on this computer: the phone names an issue it
 * was shown, and this computer reads it, hands it to an AI or reports there with what the user set up here.
 */
export function createPhoneIssues(deps: { service: () => IssuesService | null; tasks: () => TaskView[]; known: (folder: string) => boolean }) {
  /** What was shown to a phone or belongs to a task. Nothing else can be opened from there. */
  const shown = new Map<string, IssueRef>();
  const refOfUid = (uid: string): IssueRef | undefined => shown.get(uid) ?? deps.tasks().find((x) => x.origin?.ext?.uid === uid)?.origin?.ext;
  const taskOf = (uid: string): string => deps.tasks().find((x) => x.id === x.rootId && x.origin?.ext?.uid === uid && x.status !== "cancelled" && !x.archived)?.id ?? "";
  const bad = (r: { error: string; detail?: string }): { error: string; say: string } => ({ error: "issue", say: errorText(r.error, r.detail) });
  const pill = (x: Issue): Pill => ({ text: x.state.name, tone: x.state.group === "done" ? "ok" : x.state.group === "doing" ? "work" : "rest" });

  async function list(q: URLSearchParams): Promise<Reply> {
    const s = deps.service();
    const folder = q.get("project") ?? "";
    if (!s || (folder && !deps.known(folder))) return { items: [], more: "", problems: [], linked: false };
    const linked = s.view().links.some((l) => l.dir === folder);
    const inFolder = q.get("scope") === "project" && Boolean(folder);
    let cursor: Record<string, string> | undefined;
    try { cursor = q.get("more") ? (JSON.parse(q.get("more")!) as Record<string, string>) : undefined; } catch { /* from the start */ }
    const r = await s.list({ scope: inFolder ? "project" : "mine", dir: folder, open: q.get("open") !== "0", text: (q.get("text") ?? "").slice(0, 200), fresh: q.get("fresh") === "1", ...(cursor ? { cursor } : {}) });
    // The next page may bring one again with another account: what was shown first stays.
    for (const x of r.issues) if (!cursor || !shown.has(x.uid)) shown.set(x.uid, refOf(x));
    while (shown.size > 2000) shown.delete(shown.keys().next().value!);
    return {
      linked,
      items: r.issues.map((x) => ({
        uid: x.uid, key: x.key, title: x.title, pill: pill(x), task: taskOf(x.uid),
        sub: [SERVICE_NAMES[x.service], x.project.name, x.priority, x.due ? t("ext.due", { date: x.due }) : "", whoOfIssue(x, !inFolder), ago(x.updatedAt)].filter(Boolean).join(" · "),
      })),
      more: Object.keys(r.next).length ? JSON.stringify(r.next) : "",
      problems: r.problems.map((p) => t("ext.failed", { name: SERVICE_NAMES[p.service], why: errorText(p.error, p.detail) })),
    };
  }

  async function one(q: URLSearchParams): Promise<Reply> {
    const uid = q.get("uid") ?? "";
    const ref = refOfUid(uid);
    const s = deps.service();
    if (!s || !ref) return { uid, problem: t("ext.err.not_found") };
    const r = await s.look(ref, q.get("fresh") === "1");
    if ("error" in r) return { uid, key: ref.key, url: ref.url, task: taskOf(uid), problem: errorText(r.error, r.detail) };
    const x = r.issue;
    const sec = (id: string, title: string, blocks: Block[], open = true): Section[] => (blocks.length ? [{ id, title, open, blocks }] : []);
    const facts: Array<[string, string]> = [["state", x.state.name], ["priority", x.priority], ["due", x.due], ["from", x.from ?? ""], ["people", x.from ? "" : whoOfIssue(x)], ["labels", x.labels.join(", ")], ["project", `${SERVICE_NAMES[x.service]} · ${x.project.name}`], ["account", accountOf(s.view(), x)]];
    return {
      uid, key: x.key, title: x.title, url: x.url, task: taskOf(uid), problem: "",
      dir: r.link && deps.known(r.link.dir) ? r.link.dir : "",
      comments: x.comments.length,
      files: x.files.slice(0, 30).map((f) => ({ id: f.id, label: f.name })),
      sections: [
        ...sec("facts", t("ext.title"), [{ t: "facts", rows: facts.filter(([, v]) => v).map(([k, v]): [string, string] => [t(`ext.f.${k}`), v]) }]),
        ...sec("body", t("ext.body"), [x.body.trim() ? { t: "md", text: x.body } : { t: "hint", text: t("ext.noBody") }]),
        ...sec("relations", t("ext.relations"), x.relations.length ? [{ t: "rows", items: x.relations.map((k) => ({ title: `${k.key} ${k.title}`, sub: t(`ext.rel.${k.kind}`) })) }] : []),
        ...sec("comments", t("ext.comments", { n: String(x.comments.length) }), x.comments.flatMap((c): Block[] => [{ t: "h", text: `${c.author} · ${clockTime(c.at)}` }, { t: "md", text: c.text }]), false),
      ],
    };
  }

  /** What a report would say, and which states there are to choose from. Nothing is sent. */
  async function draft(q: URLSearchParams): Promise<Reply> {
    const s = deps.service();
    const id = q.get("id") ?? "";
    if (!s) return { problem: t("ext.err.not_found") };
    const r = await s.draft(id);
    if ("error" in r) return { problem: errorText(r.error, r.detail) };
    return {
      problem: "", key: r.key, text: r.text, max: r.max, sub: t(SERVICE_CAN[r.service].talk ? "ext.sheetTalk" : "ext.sheetLead", { service: SERVICE_NAMES[r.service] }), now: r.now.id, nowName: r.now.name, suggest: r.suggest,
      states: r.states.filter((k) => k.id !== r.now.id).map((k) => ({ id: k.id, label: k.name })),
      last: r.last ? t("ext.sheetLast", { time: clockTime(r.last.at) }) : "",
    };
  }

  /** `start` false: only a task that waits. The phone cannot choose what an AI may do; that follows the settings here. */
  async function take(args: Record<string, unknown>, files: Upload[], more: Record<string, unknown>): Promise<Reply> {
    const s = deps.service();
    const ref = refOfUid(String(args.uid ?? ""));
    if (!s || !ref) return bad({ error: "not_found" });
    const r = await s.take({
      ref, comments: args.comments !== false, files: (Array.isArray(args.attach) ? args.attach : []).map(String),
      dir: String(args.folder ?? ""), start: args.start === true, note: String(args.goal ?? "").slice(0, 20_000), extra: files, more,
    });
    if (!("error" in r)) return { ok: true, id: r.id, lost: r.lost };
    return r.error === "linked" && r.task ? { ok: true, id: r.task, lost: [] } : bad(r);
  }
  /** Exactly the text the user read on the phone. */
  async function report(args: Record<string, unknown>): Promise<Reply> {
    const s = deps.service();
    if (!s) return bad({ error: "not_found" });
    const text = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
    const to = text(args.to, 200);
    const from = text(args.from, 200);
    const r = await s.send({ taskId: text(args.id, 80), text: text(args.text, 30_000), ...(to ? { to } : {}), ...(from ? { from } : {}) });
    return "error" in r ? bad(r) : { ok: true, waiting: r.waiting };
  }

  /** In a task's details: the issue it came from, what went back, and the button for more. */
  function origin(x: Pick<Task, "id" | "origin">): Block[] {
    const ref = x.origin?.ext;
    const v = deps.service()?.view();
    if (!ref || !v) return [];
    const push = v.pushes.filter((p) => p.taskId === x.id).at(-1);
    const sent = v.sent.filter((p) => p.taskId === x.id).at(-1);
    const waits = push && !push.stopped && (!push.error || passesByItself(push.error));
    return [
      { t: "p", text: `${ref.key} · ${SERVICE_NAMES[ref.service]}` },
      ...(sent ? [{ t: "hint", text: t("ext.sentAt", { time: clockTime(sent.at) }) } as Block] : []),
      ...(push ? [{ t: "hint", text: waits ? t("ext.pend.waiting") : t(push.said ? "ext.pend.half" : "ext.pend.failed", { why: errorText(push.error ?? "", push.now ?? push.detail) }) } as Block] : []),
      { t: "issue", id: x.id, title: ref.key, url: ref.url, again: Boolean(sent) },
    ];
  }

  return { list, one, draft, take, report, origin, on: (): boolean => Boolean(deps.service()?.view().connections.length) };
}
