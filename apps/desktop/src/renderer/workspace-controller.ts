import type { HostsBridge } from "../../electron/preload";
import type { HostView } from "../../electron/hosts/service";
import { projectKey } from "../shared/task-core";
import { sendProject } from "./hosts-transfer.js";
import { hostError } from "./hosts-format.js";
import { t } from "./i18n.js";
import { showToast } from "./toast.js";
import { saveProject, type ProjectSource } from "./tasks-projects.js";
import type { TasksUi } from "./tasks-ui.js";
import { fingerprint, mergeProject, shared, type Baseline } from "./workspace-sync.js";
import { automaticFiles, combineSidebar, groupProjects, portableSettings, projectId, type Source, type Surface, type Workspace } from "./workspace.js";

const preference = (dir: string) => "drift.workspace.destination." + JSON.stringify(dir);
const pending = (host: string, request: string) => `drift.host.${host}.receive.${request}`;
const permission = (host: HostView, dir: string) => `drift.host.${host.id}.sync-v2.${JSON.stringify([host.hostId, dir])}`;

export function createWorkspace(api: HostsBridge, hosts: () => HostView[], current: () => string,
  ui: (id: string) => TasksUi | undefined, choose: (id: string) => void) {
  const surfaces = new Map<string, Surface>();
  const host = (id: string) => hosts().find((h) => h.id === id);
  const source = (id: string): Source => ({
    host: id, name: host(id)?.name ?? t("hosts.here"), links: host(id)?.projects ?? [], rows: [],
  });
  const sources = () => [...surfaces.keys()].map(source);
  const groups = () => groupProjects(sources().map((s) => ({ ...s, rows: ui(s.host)?.projects().rows() ?? [] })));
  function destination(dir: string): string {
    const id = localStorage.getItem(preference(dir)) ?? localStorage.getItem(preference("")) ?? "";
    return host(id) ? id : "";
  }
  const prefer = (dir: string, id: string) => localStorage.setItem(preference(dir), id);
  const projects: ProjectSource = {
    rows: () => [...groups().values()],
    current: () => projectId(source(current()), ui(current())?.projects().current() ?? ""),
    pick(id) {
      const group = groups().get(id);
      if (!group && id) return;
      choose(group?.host ?? "");
      ui(group?.host ?? "")?.projects().pick(group?.path ?? "");
    },
    add() { choose(""); ui("")?.projects().add?.(); },
    settings(id) {
      const group = groups().get(id);
      if (!group) return;
      choose(group.host);
      ui(group.host)?.projects().settings?.(group.path);
    },
  };

  const route: Workspace["route"] = (button, dir, project) => {
    const owner = button.closest<HTMLElement>("[data-owner]")?.dataset.owner;
    const task = button.dataset.open || button.dataset.chatMenu;
    if (owner !== undefined && task) {
      const surface = surfaces.get(owner);
      if (!surface) return true;
      if (!button.dataset.chatMenu && owner !== current()) choose(owner);
      surface.chat(task, button.dataset.chatMenu ? button : undefined);
      return true;
    }
    if (button.matches("[data-project-add]")) { projects.add?.(); return true; }
    if (!button.matches("[data-new-in],[data-new-chat],[data-project-menu],[data-pick]")) return false;
    const key = dir || projectId(source(current()), project);
    const group = groups().get(key);
    if (!group) {
      if (current() && button.matches("[data-new-chat]") && !project) {
        prefer("", current());
        choose("");
        surfaces.get("")?.write("");
        return true;
      }
      return Boolean(dir);
    }
    if (button.matches("[data-pick]")) {
      if (group.host === current() && group.path === project) return false;
      projects.pick(key);
    } else if (button.matches("[data-project-menu]")) {
      surfaces.get(group.host)?.menu(group.path, button);
    } else {
      choose(group.host);
      surfaces.get(group.host)?.write(group.path);
    }
    return true;
  };

  /** Use the destination's own outbox. Never replay a request on a different engine. */
  const launch: Workspace["launch"] = async (id, job, auto, memory) => {
    checkResults(id);
    await imports;
    const h = host(id);
    const target = surfaces.get(id);
    const valid = () => !!h?.hostId && host(id)?.hostId === h.hostId && host(id)?.is === "on" && host(id)?.level === "all";
    const fail = (code: string) => { showToast(hostError(code), "error"); return false; };
    if (!h?.hostId || !target || !valid()) return fail("host_offline");
    const remote = api.tasks(id);
    const local = job.input.cwd;
    let baseline: Baseline | undefined;
    let dir: string | undefined;
    if (local) {
      const trustKey = permission(h, local);
      const copy = await sendProject(api, h, async () => local, { attachments: job.files.length, memory, sync: auto, trustKey, valid });
      if (!copy) return false;
      if (!valid()) return fail("host_offline");
      dir = copy;
      const { settings } = await window.cursorTerm.tasks.state();
      const key = projectKey(settings.projects, local);
      const prefs = portableSettings(settings.projects[key] ?? {}, (await remote.state()).settings);
      if (!valid()) return fail("host_offline");
      const saved = await saveProject(remote, dir, { ...prefs, name: prefs.name || local.split(/[\\/]/).pop() });
      if (!saved.projects[dir]) return fail("failed");
      baseline = { key, here: shared(settings.projects[key] ?? {}), there: shared(saved.projects[dir]) };
      if (memory) {
        baseline.notes = [];
        const notes = await window.cursorTerm.tasks.memory(key);
        for (const original of notes) {
          const { kind, text, pinned } = original;
          if (!valid()) return fail("host_offline");
          const added = await remote.editMemory(dir, null, { kind, text });
          const note = added.find((n) => n.text === text && n.kind === kind);
          if (!note) return fail("failed");
          baseline.notes.push({ local: original.id, remote: note.id, hash: await fingerprint(original) });
          if (pinned && !note.pinned && valid()) await remote.editMemory(dir, note.id, { pinned });
        }
      }
    }
    if (!valid()) return fail("host_offline");
    const files = job.files.length ? await api.bring(id, job.files.map((f) => f.path)) : { files: [] };
    if ("error" in files) return fail(files.error);
    if (!valid()) return fail("host_offline");
    choose(id);
    const request = target.enqueue({ ...job, input: { ...job.input, cwd: dir, project: undefined }, files: files.files });
    if (local && dir && auto) {
      localStorage.setItem(pending(id, request), JSON.stringify({ hostId: h.hostId, local, dir, request, sync: true, baseline }));
      checkResults(id);
    }
    return true;
  };

  // A completed job can arrive via a notification or a fresh snapshot after Desktop restarts.
  // Consume the opt-in before importing. An ambiguous failure requires a manual fetch.
  let imports = Promise.resolve();
  function checkResults(id: string) {
    const h = host(id);
    if (!h?.hostId || h.is !== "on" || h.level !== "all") return;
    for (const x of surfaces.get(id)?.roots() ?? []) {
      if (!x.requestId || !["done", "cancelled"].includes(x.status)) continue;
      const key = pending(id, x.requestId);
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      localStorage.removeItem(key);
      if (x.status !== "done") continue;
      const manual = () => showToast(t("hosts.manual"), "info", { detail: x.title });
      imports = imports.then(async () => {
        const { baseline, ...expected } = JSON.parse(raw);
        const valid = () => expected.hostId === host(id)?.hostId && host(id)?.is === "on" && host(id)?.level === "all";
        if (expected.hostId !== host(id)?.hostId || expected.request !== x.requestId) return manual();
        if (!valid()) { localStorage.setItem(key, raw); return; }
        const result = await api.receive(id, x.id, undefined, expected);
        if ("error" in result && result.error === "host_offline") { localStorage.setItem(key, raw); return; }
        if (baseline && valid() && (!("error" in result) || result.error === "nothing_new")) {
          const clean = await mergeProject(window.cursorTerm.tasks, api.tasks(id), expected.local, expected.dir, baseline, valid).catch(() => false);
          if (!clean) showToast(t("hosts.metaConflict"), "info", { detail: x.title });
        }
        if ("error" in result) { if (result.error !== "nothing_new") manual(); return; }
        if (result.kind === "git") {
          if (typeof result.synced === "number") {
            showToast(t("hosts.receive.done", { n: String(result.synced) }), "ok", { detail: result.branch });
            return;
          }
          if (result.synced === null) {
            showToast(t("hosts.syncReview"), "info", { detail: result.branch });
            return;
          }
          showToast(t("hosts.receive.git", { branch: result.branch }), "ok", { detail: x.title });
          return;
        }
        const selected = valid() ? automaticFiles(result) : null;
        const applied = await api.takeFiles(result.staged, selected);
        if (!selected || "error" in applied || applied.beside.length) return manual();
        showToast(t("hosts.receive.done", { n: String(applied.written.length) }), "ok", { detail: x.title });
      }).catch(manual);
    }
  }
  const bridge: Workspace = {
    enabled: (id, dir, option) => !!host(id) && localStorage.getItem(permission(host(id)!, dir) + option) !== "0",
    enable: (id, dir, option, enabled) => {
      const h = host(id);
      if (h) localStorage.setItem(permission(h, dir) + option, enabled ? "1" : "0");
    },
    trusted: (id, dir) => Boolean(host(id) && localStorage.getItem(permission(host(id)!, dir)) === "1"),
    revoke: (id, dir) => { const h = host(id); if (h) localStorage.setItem(permission(h, dir), "0"); },
    route, launch, destination, prefer, options: hosts,
    runtime: (id) => surfaces.get(id)?.runtime(),
    archived: () => [...surfaces.values()].reduce((n, s) => n + s.roots().filter((r) => r.archived).length, 0),
    merge: (input) => combineSidebar(input, sources(), current(), surfaces),
  };
  return {
    projects, prefer, checkResults,
    attach(id: string, tasks: TasksUi) { surfaces.set(id, tasks.workspace(bridge)); },
    detach(id: string) { surfaces.delete(id); },
    refresh(id?: string) {
      if (id) checkResults(id);
      surfaces.get(current())?.refresh();
    },
  };
}
