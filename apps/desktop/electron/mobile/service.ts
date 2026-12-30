import { tellApart } from "../../src/renderer/tasks-projects.js";
import type { IpcMain } from "electron";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { isOwnNetwork, isPrivateNet, mayDo, PHONE_ACTIONS, type AlertKind, type Command, type Level, type MobileView, type PhoneAction } from "../../src/shared/mobile";
import { askOf, isPermission, type Decision } from "../../src/shared/decisions";
import { pageOf } from "../../src/shared/task-env";
import { AUTO_PROFILE, homeOf, projectOf, isFinished, settingsFor, tooLong, type Task, type TaskOrigin, type TaskPolicy } from "../../src/shared/task-core";
import { setLocale, t } from "../../src/renderer/i18n.js";
import { bareReason, decisionTitle, errorWords } from "../../src/renderer/tasks-format.js";
import { MEMORY_KINDS } from "../../src/shared/memory";
import { modeOf, TASK_MODES, type TaskMode } from "../../src/shared/task-mode";
import { WORK_KINDS, type WorkKind } from "../../src/shared/work-kind";
import type { TaskNotice } from "../tasks/engine";
import type { TaskService, TaskView } from "../tasks/service";
import type { IssuesService } from "../issues/service";
import { createPhoneIssues } from "./issues";
import { createLink, type LinkDeps, type PhoneRequest, type Reply, type Upload } from "./server";
import { createView, familyReceipt, forPhone, ONLY_HERE, titleForPhone } from "./view";

/** The phone's app has its own words for these. */
const PHONE_SAYS = new Set(["no_folder", "ai_signed_out"]);

/**
 * The phone's side of the task service. Every command ends in the same function as a click in the
 * window; what is decided here is only what a phone may ask for. It never chooses how much an AI
 * may do: a task made on a phone gets the permission set on this computer.
 */
export type MobileDeps = {
  dataDir: () => string;
  /** How long a phone waits for a server to start before it hears "still starting". */
  patience?: number;
  secrets: LinkDeps["secrets"];
  tasks: TaskService["client"];
  hostName: string;
  /** On a computer that may be reachable from the internet: its private addresses. It listens on one of them, a VPN first, and otherwise not at all. */
  only?: () => string[];
  appVersion: string;
  locale: () => "ko" | "en";
  changed: (v: MobileView) => void;
  /** Background work and staying awake follow from these settings. */
  settings: (s: { on: boolean; background: boolean; awake: boolean }) => void;
  /** A team task as this computer knows it; a phone only names it. `userId`: who the phone is signed in as. */
  /** The user picks a folder on this computer; a phone never names one. */
  pickFolder: () => Promise<string | null>;
  teamRequest: (workspaceId: string, taskId: string, userId: string) => Promise<{ goal: string; origin: TaskOrigin } | { error: string }>;
  /** Work of other services, read and written with the accounts of this computer. */
  issues?: () => IssuesService | null;
};

export type MobileChange =
  | { what: "set"; on?: boolean; background?: boolean; awake?: boolean; address?: string }
  | { what: "folder"; remove?: string; add?: string }
  | { what: "pair" | "pair-end" | "rekey" }
  | { what: "answer"; id: string; level: string | null }
  | { what: "level"; id: string; level: string }
  | { what: "remove"; id: string };

/** Real networks first, then VPN, then the adapters of virtual machines. */
export function ownAddresses(list = networkInterfaces()): string[] {
  const rank = (name: string, a: string): number => (/vEthernet|virtual|vmware|docker|wsl|hyper-v|^br-|^veth/i.test(name) ? 3 : a.startsWith("100.") ? 1 : a.startsWith("169.254.") ? 4 : 0);
  return Object.entries(list)
    .flatMap(([name, all]) => (all ?? []).filter((a) => a.family === "IPv4" && !a.internal && isOwnNetwork(a.address)).map((a) => ({ a: a.address, r: rank(name, a.address) })))
    .filter((x) => x.r < 4)
    .sort((x, y) => x.r - y.r)
    .map((x) => x.a)
    .slice(0, 6);
}

/** Where such a computer listens: where the user said, else on the VPN, else nowhere. */
export const whereOnly = (own: string[], chosen: string): string => (own.includes(chosen) ? chosen : (own.find(isPrivateNet) ?? ""));

const DECISION_ALERT: Record<Decision["kind"], AlertKind> = { question: "question", approval: "approval", qa: "qa", result: "needsUser", account: "limit", stuck: "needsUser", origin: "origin", start: "needsUser" };
/** A permission, a question, or a session that needs a look: told apart, as the user can choose which to hear of. */
const alertOf = (d: Decision): AlertKind => (d.kind !== "approval" || d.tool || isPermission(askOf(d.reason)) ? DECISION_ALERT[d.kind] : d.reason === "question" ? "question" : "needsUser");
const str = (v: unknown, max = 20_000): string => (typeof v === "string" ? v.slice(0, max) : "");

/** Every file a task shows. A phone gets these and no others, whatever path it names. */
export function shownFiles(tasks: TaskView[]): Set<string> {
  const out = new Set<string>();
  const add = (f: string | undefined): void => { if (f) out.add(f); };
  for (const x of tasks) {
    for (const r of [x.report]) { r?.changedFiles.forEach(add); r?.artifacts.forEach(add); }
    x.versions?.forEach((v) => v.files.forEach((f) => add(f.path)));
    x.attachments?.forEach((a) => add(a.path));
    for (const q of x.qa) for (const r of Object.values(q.results)) r?.evidence.forEach(add);
  }
  return out;
}

const QA = ["auto", "always", "off"] as const;
/** How a new task is handled. What an AI may do without asking is not among these: that stays a choice on this computer. */
export function optionsOf(raw: unknown): { kind?: WorkKind; mode?: TaskMode; worktree?: boolean; policy: Partial<TaskPolicy> } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const kind = WORK_KINDS.find((k) => k === o.kind);
  const qa = QA.find((k) => k === o.qa);
  const mode = modeOf(o.mode);
  return {
    ...(kind ? { kind } : {}),
    ...(mode ? { mode } : {}),
    ...(o.worktree === "true" ? { worktree: true } : {}),
    policy: { ...(qa ? { qa } : {}), ...(o.confirmResult === "true" || o.confirmResult === "false" ? { confirmResult: o.confirmResult === "true" } : {}) },
  };
}

export function createMobileService(deps: MobileDeps) {
  const view = createView(deps.tasks.state);
  const treeOf = (id: string): TaskView[] => {
    const all = deps.tasks.state().tasks;
    const root = all.find((x) => x.id === id)?.rootId;
    return all.filter((x) => x.rootId === root);
  };
  const sameFolder = (dir: string): string => (process.platform === "win32" ? path.normalize(dir).toLowerCase() : path.normalize(dir));
  /** Folders the user opened to phones and those tasks have run in: a phone picks from these and cannot name another. */
  const folders = (tasks: TaskView[]): Array<{ path: string; name: string; qa: string }> => {
    const own = deps.tasks.state().settings.projects;
    // One folder is written with either slash; the way its settings are kept under stands for it.
    const same = new Map<string, string>();
    const once = (dir: string): void => { const k = sameFolder(dir); if (!same.has(k) || (own[dir] && !own[same.get(k)!])) same.set(k, dir); };
    [...link.settings().folders.filter((p) => existsSync(p)), ...Object.keys(own).filter((p) => existsSync(p)), ...tasks.filter((x) => x.id === x.rootId).sort((a, b) => b.updatedAt - a.updatedAt).flatMap((x) => [projectOf(x), homeOf(x)])].filter(Boolean).forEach(once);
    const all = [...same.values()].slice(0, 60).map((dir) => ({ dir, name: own[dir]?.name || path.basename(dir) }));
    const apart = tellApart(all);
    const s = deps.tasks.state().settings;
    // What "as set for the project" comes to there.
    return all.map((p) => ({ path: p.dir, name: apart.get(p.dir) ?? p.name, qa: t(`task.opt.qa.${settingsFor(s, p.dir).policy.qa}`) }));
  };

  const known = (folder: string): boolean => folders(deps.tasks.state().tasks).some((f) => sameFolder(f.path) === sameFolder(folder));
  const issues = createPhoneIssues({ service: () => deps.issues?.() ?? null, tasks: () => deps.tasks.state().tasks, known });
  const memoryOf = (folder: string): Reply => ({
    kinds: MEMORY_KINDS.map((k) => ({ id: k, label: t(`task.mem.${k}`) })),
    notes: deps.tasks.memory.list(folder).map((n) => ({ id: n.id, kind: n.kind, text: n.text, pinned: Boolean(n.pinned), by: n.from === "user" ? t("task.mem.byYou") : t("task.mem.byTask", { id: n.from }) })),
  });

  /** The reason in words, where there are any: the app knows only the codes it was built with. */
  function said(r: Reply): Reply {
    // What another service answered is in words already.
    if (!("error" in r) || "say" in r) return r;
    const error = bareReason(String(r.error));
    const say = PHONE_SAYS.has(error) ? "" : errorWords(error);
    deps.tasks.trouble?.("phone", r.error);
    return { ...r, error, ...(say ? { say } : {}) };
  }

  const run = async (...a: Parameters<typeof work>): Promise<Reply> => said(await work(...a));
  async function work(cmd: Command, args: Record<string, unknown>, from: { device: string; level?: Level; uploads: (ids: unknown) => Upload[] | null; request?: PhoneRequest }): Promise<Reply> {
    setLocale(deps.locale());
    const id = str(args.id, 80);
    const files = from.uploads(args.files);
    const asked = { ...from.request, ...(typeof args.seen === "string" ? { seen: args.seen } : {}) };
    if (cmd === "create" || cmd === "instruct" || cmd === "issue") {
      if (!files) return { error: "attachment_missing" };
    }
    switch (cmd) {
      case "seen": {
        const { rows, receipt } = familyReceipt(treeOf(id));
        if (!receipt || receipt !== args.receipt) return { error: "changed" };
        return deps.tasks.acknowledge(rows);
      }
      case "decide":
        if (args.option === ONLY_HERE || args.option === "session") return { error: "unknown_option" };
        // A new task is not an answer: it needs what `create` needs.
        if (args.option === "start-task" && !mayDo(from.level ?? "view", "create")) return { error: "level" };
        return deps.tasks.done(deps.tasks.decide(str(args.id, 300), { ...(typeof args.option === "string" ? { option: args.option } : {}), ...(str(args.text).trim() ? { text: str(args.text) } : {}) }, from.device) as Reply);
      case "pause": return ((await deps.tasks.act("pause", id, asked)) ?? { ok: true }) as Reply;
      case "act": {
        const action = str(args.action, 20) as PhoneAction;
        if (!PHONE_ACTIONS.includes(action)) return { error: "unknown_action" };
        const did = Promise.resolve(deps.tasks.act(action, id, asked)).then((r) => (r ?? { ok: true }) as Reply);
        if (action !== "server-start") return did;
        // A server takes its time; the phone sees in the task how that went.
        let timer: NodeJS.Timeout | undefined;
        const slow = new Promise<Reply>((r) => { timer = setTimeout(() => r({ ok: true, pending: true, later: did.then(said, () => ({ error: "failed" })) }), deps.patience ?? 10_000); });
        return Promise.race([did, slow]).finally(() => clearTimeout(timer));
      }
      // The phone lets go of what it sent with the answer: from there on it must be safe on this computer.
      case "instruct": return deps.tasks.onDisk(deps.tasks.instruct(id, str(args.text, Infinity), files!, str(args.requestId, 160), args.options as import("../../src/shared/task-core").InstructionOptions | undefined, { stamp: from.request?.stamp }) as Reply);
      case "edit": {
        const title = str(args.title, 200);
        return deps.tasks.edit(id, title ? { title } : { mode: str(args.mode, 20) });
      }
      case "handoff": return (await deps.tasks.handoff(id, str(args.profileId, 80), from.request)) as Reply;
      case "propose": return deps.tasks.takeProposal(id, str(args.proposalId, 80)) as Reply;
      case "memory": {
        const folder = str(args.folder, 1000);
        if (!known(folder)) return { error: "no_folder" };
        const note = str(args.note, 80);
        if (note) deps.tasks.memory.edit(folder, note, { ...(typeof args.text === "string" ? { text: str(args.text, 2000) } : {}), ...(args.kind ? { kind: str(args.kind, 20) } : {}), ...(typeof args.pinned === "boolean" ? { pinned: args.pinned } : {}) });
        else {
          const r = deps.tasks.memory.add(folder, str(args.kind, 20), str(args.text, 2000), "user");
          if ("error" in r) return { error: r.error === "empty" ? "empty_goal" : "memory_full" };
        }
        return memoryOf(folder);
      }
      case "share": {
        const x = treeOf(id).find((k) => k.id === id);
        if (x?.origin?.kind !== "team") return { error: "not_found" };
        const known = new Set((x.versions?.at(-1)?.files ?? []).map((f) => f.path));
        const list = (Array.isArray(args.files) ? args.files : []).map(String);
        if (list.some((f) => !known.has(f))) return { error: "file" };
        // The text the user read and confirmed on the phone, not one made here.
        return deps.tasks.share({ id, channel: "", name: "", text: str(args.text, 40_000), files: list });
      }
      case "report": return issues.report(args);
      case "issue": {
        const folder = str(args.folder, 1000);
        if (folder && !known(folder)) return { error: "no_folder" };
        if (tooLong(str(args.goal, Infinity))) return { error: "too_long" };
        const { kind, mode, worktree, policy } = optionsOf(args.options);
        const profileId = str(args.profileId, 80);
        return issues.take({ ...args, folder }, files!, { ...(profileId ? { profileId } : {}), ...(kind ? { kind } : {}), ...(mode ? { mode } : {}), policy, worktree: Boolean(folder) && worktree === true });
      }
      case "create": {
        const folder = str(args.folder, 1000);
        if (folder && !known(folder)) return { error: "no_folder" };
        const { kind, mode, worktree, policy } = optionsOf(args.options);
        const profileId = str(args.profileId, 80);
        const team = args.team as { workspaceId?: unknown; taskId?: unknown; userId?: unknown } | undefined;
        const req = team ? await deps.teamRequest(str(team.workspaceId, 80), str(team.taskId, 80), str(team.userId, 80)) : null;
        if (req && "error" in req) return req;
        const own = str(args.goal, Infinity).trim();
        if (tooLong(own)) return { error: "too_long" };
        const goal = [req?.goal, own].filter(Boolean).join("\n\n");
        return deps.tasks.onDisk(deps.tasks.begin(
          { goal, ...(req ? { said: own } : {}), ...(from.request?.stamp ? { stamp: from.request.stamp } : {}), ...(str(args.requestId, 160) || from.request ? { requestId: str(args.requestId, 160) || from.request!.requestId } : {}), ...(folder ? { cwd: folder } : {}), ...(profileId ? { profileId } : {}), ...(req ? { origin: req.origin } : {}), ...(kind ? { kind } : {}), ...(mode ? { mode } : {}), policy, worktree: Boolean(folder) && worktree === true },
          files!, args.takeOver === true
        ));
      }
    }
  }

  const link = createLink({
    said: (r) => {
      setLocale(deps.locale());
      // Without what it was about nobody can say what failed.
      return "error" in r && r.error === "failed" ? r : said(r);
    },
    dir: () => path.join(deps.dataDir(), "mobile"),
    secrets: deps.secrets,
    hostName: deps.hostName,
    appVersion: deps.appVersion,
    addresses: () => (deps.only ? [whereOnly(deps.only(), link.settings().address ?? "")].filter(Boolean) : ownAddresses()),
    ...(deps.only ? { only: (chosen: string) => whereOnly(deps.only!(), chosen) } : {}),
    ledger: () => { const { ledger, now } = deps.tasks.requests.view(); return { ledger, now }; },
    changed: () => deps.changed(seen()),
    snapshot: () => {
      setLocale(deps.locale());
      const s = forPhone(deps.tasks.state());
      return {
        rows: view.rows(s),
        rest: {
          decisions: view.decisions(s),
          projects: view.projects(s),
          profiles: [{ id: AUTO_PROFILE, label: t("task.set.autoPick"), ready: true }, ...view.profiles(s)],
          defaultProfile: s.settings.defaultProfileId,
          folders: folders(s.tasks),
          issues: issues.on(),
          // Without choices: a switch.
          options: [
            { id: "mode", label: t("task.mode"), value: "", choices: ["", ...TASK_MODES].map((k) => ({ id: k, label: t(`task.mode.${k || "project"}`), ...(k ? { hint: t(k === "team" ? "task.mode.team.split" : `task.mode.${k}.hint`) } : {}) })) },
            { id: "kind", label: t("task.opt.kind"), value: "", choices: ["", ...WORK_KINDS].map((k) => ({ id: k, label: t(`task.kind.${k || "auto"}`) })) },
            { id: "qa", label: t("task.opt.qa"), value: "", choices: ["", ...QA].map((k) => ({ id: k, label: k ? t(`task.opt.qa.${k}`) : t("task.mode.asSet", { v: t(`task.opt.qa.${s.settings.policy.qa}`) }) })) },
            { id: "confirmResult", label: t("task.opt.confirmResult"), value: String(s.settings.policy.confirmResult), choices: [] },
            { id: "worktree", label: t("task.opt.worktree"), value: "false", choices: [] },
          ],
        },
      };
    },
    preview: (id) => {
      const x = deps.tasks.state().tasks.find((k) => k.id === id && k.id === k.rootId);
      return x && pageOf(x);
    },
    file: (q) => {
      const id = q.get("id") ?? "";
      const ref = q.get("ref") ?? "";
      return shownFiles(treeOf(id)).has(ref) ? deps.tasks.file(id, ref) : null;
    },
    read: {
      task: async (q) => {
        // "It has arrived" makes a phone let go of it: true only once it is on disk.
        const sent = (q.get("sent") ?? "").split(",").filter((s) => /^[0-9a-f-]{36}$/.test(s)).slice(0, 20);
        const safe = !sent.length || !("error" in (await deps.tasks.onDisk({ ok: true })));
        setLocale(deps.locale());
        return view.detail(q.get("id") ?? "", deps.tasks.shareText, issues.origin, safe ? sent : []) ?? { error: "not_found" };
      },
      issues: (q) => { setLocale(deps.locale()); return issues.list(q); },
      issue: (q) => { setLocale(deps.locale()); return issues.one(q); },
      report: (q) => { setLocale(deps.locale()); return issues.draft(q); },
      memory: (q) => {
        setLocale(deps.locale());
        const folder = q.get("folder") ?? "";
        return known(folder) ? memoryOf(folder) : { error: "no_folder" };
      },
      log: async (q) => {
        setLocale(deps.locale());
        const id = q.get("id") ?? "";
        return (treeOf(id).length ? view.activity(id, await deps.tasks.activity(id)) : null) ?? { error: "not_found" };
      },
      // Since the task began, as in the window: what was dirty before is not the AI's.
      changes: async (q) => {
        setLocale(deps.locale());
        return view.changes(await deps.tasks.changes(q.get("id") ?? ""));
      },
      diff: async (q) => {
        setLocale(deps.locale());
        const r = await deps.tasks.changeDiff(q.get("id") ?? "", q.get("path") ?? "");
        return "error" in r ? { diff: "", truncated: false, note: view.diffError(r.error) } : r;
      },
      space: async (q) => {
        setLocale(deps.locale());
        return { sections: view.space(q.get("page") === "results" ? "results" : "sessions", q.get("project") ?? "") };
      },
      usage: async (q) => {
        setLocale(deps.locale());
        return { sections: view.usage(await deps.tasks.usage(), q.get("project") ?? "") };
      },
    },
    run,
  });

  // What was already waiting when Drift started is not news.
  let waiting: Set<string> | null = null;
  let liveTimer: NodeJS.Timeout | null = null;
  function alert(x: Pick<Task, "id" | "title" | "projectDir">, kind: AlertKind, text: string, part: boolean): void {
    link.alert({ kind, taskId: x.id, title: titleForPhone(x.title, part), text, folder: x.projectDir });
  }

  const apply = (): void => deps.settings(link.settings());
  const seen = (): MobileView => ({ ...link.view(), ...(deps.only ? { only: { chosen: link.settings().address ?? "", from: deps.only() } } : {}) });
  /** What the settings page can do. */
  async function change(p: MobileChange): Promise<MobileView> {
    switch (p?.what) {
      case "set": await link.set({ on: p.on, background: p.background, awake: p.awake, ...(deps.only ? { address: p.address } : {}) }); apply(); break;
      case "folder": {
        const now = link.settings().folders;
        const add = p.remove ? null : (p.add ?? (await deps.pickFolder()));
        await link.set({ folders: p.remove ? now.filter((f) => f !== p.remove) : add ? [...now, add] : now });
        link.push();
        break;
      }
      case "pair": link.beginPairing(); break;
      case "pair-end": link.endPairing(); break;
      case "answer":
        link.answer(String(p.id), p.level);
        await new Promise((r) => setImmediate(r)); // the phone is on the list by then
        break;
      case "level": link.setLevel(String(p.id), p.level); break;
      case "remove": link.remove(String(p.id)); break;
      case "rekey": await link.rekey(); break;
    }
    return seen();
  }
  return {
    change,
    start: async (): Promise<void> => { apply(); await link.start(); },
    dispose: link.dispose,
    view: seen,
    /** Something about the tasks changed. */
    tasksChanged(): void {
      if (!link.settings().on) return;
      const s = deps.tasks.state();
      const before = waiting;
      waiting = new Set(s.decisions.map((d) => d.id));
      if (before) {
        setLocale(deps.locale());
        for (const d of s.decisions) {
          const root = s.tasks.find((x) => x.id === d.rootId);
          if (!before.has(d.id) && root) alert({ ...root, id: d.taskId, title: d.taskTitle }, alertOf(d), decisionTitle(d), d.taskId !== d.rootId);
        }
      }
      link.push();
    },
    /** An AI did its next step: worth a look, not worth more than one a second or two. */
    liveChanged(): void {
      if (!link.settings().on || liveTimer) return;
      liveTimer = setTimeout(() => { liveTimer = null; link.push(); }, 1500);
      liveTimer.unref?.();
    },
    /** What the desktop notifies about, too. A question or approval is told as a decision above. */
    notice(x: Task, kind: TaskNotice): void {
      if (kind === "needsUser" || kind === "origin" || (kind === "failed" && !isFinished(x.status))) return;
      setLocale(deps.locale());
      alert(x, kind, t(`phone.alert.${kind === "done" && x.statusReason === "answered" ? "answered" : kind}`), x.id !== x.rootId);
    },
    registerIpc(ipc: Pick<IpcMain, "handle">): void {
      const on = (channel: string, what: MobileChange["what"], as: (p: any) => object = (p) => p ?? {}): void => ipc.handle(`mobile:${channel}`, (_e, p: unknown) => change({ ...as(p), what } as MobileChange));
      ipc.handle("mobile:state", seen);
      on("set", "set");
      on("folder", "folder", (p) => ({ remove: p?.remove }));
      on("pair", "pair");
      on("pair-end", "pair-end");
      on("answer", "answer");
      on("level", "level");
      on("remove", "remove", (id) => ({ id }));
      on("rekey", "rekey");
    },
  };
}
export type MobileService = ReturnType<typeof createMobileService>;
