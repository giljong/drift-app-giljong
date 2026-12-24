import type { IpcMain } from "electron";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { isOwnNetwork, PHONE_ACTIONS, type AlertKind, type Command, type MobileView, type PhoneAction } from "../../src/shared/mobile";
import type { Decision } from "../../src/shared/decisions";
import { AUTO_PROFILE, isFinished, type Task, type TaskOrigin } from "../../src/shared/task-core";
import { setLocale, t } from "../../src/renderer/i18n.js";
import { decisionTitle } from "../../src/renderer/tasks-format.js";
import type { SecretStore } from "../secret-store";
import type { TaskNotice } from "../tasks/engine";
import type { TaskService, TaskView } from "../tasks/service";
import { readChangeDiff, readChanges } from "../git-changes";
import { createLink, type Reply, type Upload } from "./server";
import { createView } from "./view";

/**
 * The phone's side of the task service. Every command ends in the same function as a click in the
 * window; what is decided here is only what a phone may ask for. It never chooses how much an AI
 * may do: a task made on a phone gets the permission set on this computer.
 */
export type MobileDeps = {
  dataDir: () => string;
  secrets: SecretStore;
  tasks: TaskService["client"];
  hostName: string;
  appVersion: string;
  locale: () => "ko" | "en";
  changed: (v: MobileView) => void;
  /** Background work and staying awake follow from these settings. */
  settings: (s: { on: boolean; background: boolean; awake: boolean }) => void;
  /** A team task as this computer knows it; a phone only names it. `userId`: who the phone is signed in as. */
  teamRequest: (workspaceId: string, taskId: string, userId: string) => { goal: string; origin: TaskOrigin } | { error: string };
};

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

const DECISION_ALERT: Record<Decision["kind"], AlertKind> = { question: "question", approval: "approval", qa: "qa", result: "needsUser", account: "limit", stuck: "needsUser", origin: "origin" };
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

export function createMobileService(deps: MobileDeps) {
  const view = createView(deps.tasks.state);
  const treeOf = (id: string): TaskView[] => {
    const all = deps.tasks.state().tasks;
    const root = all.find((x) => x.id === id)?.rootId;
    return all.filter((x) => x.rootId === root);
  };
  const cwdOf = (q: URLSearchParams): string => treeOf(q.get("id") ?? "").find((x) => x.id === q.get("id"))?.cwd ?? "";
  /** Folders tasks have run in: a phone picks from these and cannot name another. */
  const folders = (tasks: TaskView[]): Array<{ path: string; name: string }> =>
    [...new Set(tasks.filter((x) => x.id === x.rootId).sort((a, b) => b.updatedAt - a.updatedAt).map((x) => x.projectDir))].slice(0, 30).map((p) => ({ path: p, name: path.basename(p) }));

  async function run(cmd: Command, args: Record<string, unknown>, from: { device: string; uploads: (ids: unknown) => Upload[] | null }): Promise<Reply> {
    setLocale(deps.locale());
    const id = str(args.id, 80);
    const files = from.uploads(args.files);
    if (cmd === "create" || cmd === "instruct") {
      if (!files) return { error: "attachment_missing" };
    }
    switch (cmd) {
      case "decide": return deps.tasks.decide(str(args.id, 300), { ...(typeof args.option === "string" ? { option: args.option } : {}), ...(str(args.text).trim() ? { text: str(args.text) } : {}) }, from.device) as Reply;
      case "pause": return ((await deps.tasks.act("pause", id)) ?? { ok: true }) as Reply;
      case "act": {
        const action = str(args.action, 20) as PhoneAction;
        return PHONE_ACTIONS.includes(action) ? (((await deps.tasks.act(action, id)) ?? { ok: true }) as Reply) : { error: "unknown_action" };
      }
      case "instruct": return deps.tasks.instruct(id, str(args.text), files!) as Reply;
      case "handoff": return deps.tasks.handoff(id, str(args.profileId, 80)) as Reply;
      case "propose": return deps.tasks.takeProposal(id, str(args.proposalId, 80)) as Reply;
      case "share": {
        const x = treeOf(id).find((k) => k.id === id);
        if (x?.origin?.kind !== "team") return { error: "not_found" };
        const known = new Set((x.versions?.at(-1)?.files ?? []).map((f) => f.path));
        const list = (Array.isArray(args.files) ? args.files : []).map(String);
        if (list.some((f) => !known.has(f))) return { error: "file" };
        // The text the user read and confirmed on the phone, not one made here.
        return deps.tasks.share({ id, channel: "", name: "", text: str(args.text, 40_000), files: list });
      }
      case "create": {
        const s = deps.tasks.state();
        const folder = str(args.folder, 1000);
        if (folder && !folders(s.tasks).some((f) => f.path === folder)) return { error: "no_folder" };
        const profileId = str(args.profileId, 80);
        const team = args.team as { workspaceId?: unknown; taskId?: unknown; userId?: unknown } | undefined;
        const req = team ? deps.teamRequest(str(team.workspaceId, 80), str(team.taskId, 80), str(team.userId, 80)) : null;
        if (req && "error" in req) return req;
        const goal = [req?.goal, str(args.goal).trim()].filter(Boolean).join("\n\n");
        return deps.tasks.begin(
          { goal, ...(folder ? { cwd: folder } : {}), ...(profileId ? { profileId } : {}), ...(req ? { origin: req.origin } : {}) },
          files!, args.takeOver === true
        );
      }
    }
  }

  const link = createLink({
    dir: () => path.join(deps.dataDir(), "mobile"),
    secrets: deps.secrets,
    hostName: deps.hostName,
    appVersion: deps.appVersion,
    addresses: ownAddresses,
    changed: () => deps.changed(link.view()),
    snapshot: () => {
      setLocale(deps.locale());
      const s = deps.tasks.state();
      return {
        rows: view.rows(s),
        rest: {
          decisions: view.decisions(s),
          profiles: [{ id: AUTO_PROFILE, label: t("task.set.autoPick"), ready: true }, ...view.profiles(s)],
          defaultProfile: s.settings.defaultProfileId,
          folders: folders(s.tasks),
        },
      };
    },
    file: (q) => {
      const id = q.get("id") ?? "";
      const ref = q.get("ref") ?? "";
      return shownFiles(treeOf(id)).has(ref) ? deps.tasks.file(id, ref) : null;
    },
    read: {
      task: (q) => {
        setLocale(deps.locale());
        return view.detail(q.get("id") ?? "", deps.tasks.shareText) ?? { error: "not_found" };
      },
      log: async (q) => ({ steps: await deps.tasks.conversation(q.get("id") ?? "") }),
      changes: async (q) => {
        const cwd = cwdOf(q);
        const c = cwd ? await readChanges(cwd) : { repo: false as const };
        if (!c.repo) return { repo: false, files: [] };
        return {
          repo: true, branch: c.branch ?? "",
          files: c.files.slice(0, 500).map((f) => ({
            path: f.path, status: f.unstaged?.status ?? f.staged?.status ?? "",
            add: (f.unstaged?.add ?? 0) + (f.staged?.add ?? 0), del: (f.unstaged?.del ?? 0) + (f.staged?.del ?? 0),
          })),
        };
      },
      diff: async (q) => {
        const cwd = cwdOf(q);
        const c = cwd ? await readChanges(cwd) : { repo: false as const };
        // Looked up in git's own list, so that a path cannot lead out of the folder.
        const f = c.repo ? c.files.find((x) => x.path === q.get("path")) : undefined;
        if (!c.repo || !f) return { error: "not_found" };
        const parts = await Promise.all([
          f.staged ? readChangeDiff(c.root, f.path, "staged", false) : null,
          f.unstaged ? readChangeDiff(c.root, f.path, "unstaged", /^(\?|\?\?|U|A)$/.test(f.unstaged.status) && !f.staged) : null,
        ]);
        const diffs = parts.flatMap((p) => (p && "diff" in p ? [p] : []));
        return diffs.length ? { diff: diffs.map((d) => d.diff).join("\n"), truncated: diffs.some((d) => d.truncated) } : { error: "not_found" };
      },
      usage: async () => {
        setLocale(deps.locale());
        return { sections: view.usage(await deps.tasks.usage()) };
      },
    },
    run,
  });

  // What was already waiting when Drift started is not news.
  let known: Set<string> | null = null;
  function alert(x: Pick<Task, "id" | "title" | "projectDir">, kind: AlertKind, text: string): void {
    link.alert({ kind, taskId: x.id, title: x.title, text, folder: x.projectDir });
  }

  const apply = (): void => deps.settings(link.settings());
  return {
    start: async (): Promise<void> => { apply(); await link.start(); },
    dispose: link.dispose,
    view: link.view,
    /** Something about the tasks changed. */
    tasksChanged(): void {
      if (!link.settings().on) return;
      const s = deps.tasks.state();
      const before = known;
      known = new Set(s.decisions.map((d) => d.id));
      if (before) {
        setLocale(deps.locale());
        for (const d of s.decisions) {
          const root = s.tasks.find((x) => x.id === d.rootId);
          if (!before.has(d.id) && root) alert({ ...root, id: d.taskId, title: d.taskTitle }, DECISION_ALERT[d.kind], decisionTitle(d));
        }
      }
      link.push();
    },
    /** What the desktop notifies about, too. A question or approval is told as a decision above. */
    notice(x: Task, kind: TaskNotice): void {
      if (kind === "needsUser" || kind === "origin" || (kind === "failed" && !isFinished(x.status))) return;
      setLocale(deps.locale());
      alert(x, kind, t(`phone.alert.${kind}`));
    },
    registerIpc(ipc: Pick<IpcMain, "handle">): void {
      ipc.handle("mobile:state", () => link.view());
      ipc.handle("mobile:set", async (_e, p: { on?: boolean; background?: boolean; awake?: boolean }) => { await link.set(p ?? {}); apply(); return link.view(); });
      ipc.handle("mobile:pair", () => { link.beginPairing(); return link.view(); });
      ipc.handle("mobile:pair-end", () => { link.endPairing(); return link.view(); });
      ipc.handle("mobile:answer", async (_e, p: { id: string; level: string | null }) => {
        link.answer(p.id, p.level);
        await new Promise((r) => setImmediate(r)); // the phone is on the list by then
        return link.view();
      });
      ipc.handle("mobile:level", (_e, p: { id: string; level: string }) => { link.setLevel(p.id, p.level); return link.view(); });
      ipc.handle("mobile:remove", (_e, id: string) => { link.remove(id); return link.view(); });
    },
  };
}
export type MobileService = ReturnType<typeof createMobileService>;
