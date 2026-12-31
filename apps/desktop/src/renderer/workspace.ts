import type { HostView, ReceiveResult } from "../../electron/hosts/service";
import type { NewTaskInput, TasksState, TaskView } from "../../electron/tasks/service";
import type { AgentProfile, ProjectSettings, TaskSettings } from "../shared/task-core";
import { identity } from "../shared/project-access.js";
import type { Chat, SidebarInput } from "./tasks-sidebar";
import type { ProjectRow } from "./tasks-projects";

export type Source = { host: string; name: string; links: HostView["projects"]; rows: ProjectRow[] };
export type Group = ProjectRow & { host: string; members: { host: string; dir: string }[] };

/** Never resolve conflicts or activate project configuration without a review. */
export function automaticFiles(result: Extract<ReceiveResult, { kind: "folder" }>): string[] | null {
  if (result.gone.length || result.left.length || result.files.some((f) => f.influence || f.stand === "both")) return null;
  return result.files.filter((f) => f.stand !== "same").map((f) => f.path);
}

/** Local paths are absolute. Unlinked remote paths live in a disjoint namespace. */
export function projectId(source: Pick<Source, "host" | "links">, dir: string): string {
  if (!source.host || !dir) return dir;
  return source.links.find((p) => p.dir === dir)?.local ?? JSON.stringify([source.host, dir]);
}

/** Only the explicit transfer mapping connects two folders. Never infer it from a basename. */
export function groupProjects(sources: Source[]): Map<string, Group> {
  const out = new Map<string, Group>();
  for (const source of sources) {
    const rows = new Map(source.rows.map((r) => [r.id, r]));
    for (const p of source.links) if (!rows.has(p.dir)) rows.set(p.dir, { id: p.dir, path: p.dir, name: p.dir, live: 0, need: 0 });
    for (const row of rows.values()) {
      const id = projectId(source, row.id);
      const linked = id !== row.id && source.links.some((p) => p.dir === row.id);
      const name = linked ? id.split(/[\\/]/).pop() || id : source.host ? `${row.name} · ${source.name}` : row.name;
      const group: Group = out.get(id) ?? { id, name, path: linked ? id : row.path, host: linked ? "" : source.host, members: [], need: 0, live: 0 };
      if (!source.host) group.name = row.name;
      group.members.push({ host: source.host, dir: row.id });
      group.need += row.need;
      group.live += row.live;
      out.set(id, group);
    }
  }
  return out;
}

/** A snapshot for a new copy. Commands, environment variables, machine paths and credentials stay behind. */
export function portableSettings(p: ProjectSettings, target: TaskSettings): ProjectSettings {
  const { name, memory, worktree, allowedAccounts, transfer, policy } = p;
  const roles = Object.fromEntries(Object.entries(p.roles ?? {}).filter(([, id]) => target.profiles.some((x) => x.id === id)));
  const known = new Set(target.profiles.map((profile) => identity(target, profile)));
  return { name, memory, worktree, allowedAccounts: allowedAccounts?.filter((key) => known.has(key)), transfer, roles, policy: policy && {
    ...policy, permission: policy.permission === "ask" ? "ask" : target.policy.permission,
  } };
}

export type Launch = { text: string; criteria: string; input: NewTaskInput; files: { name: string; path: string }[] };
export type Runtime = Pick<TasksState, "accounts" | "services" | "signedOut"> & {
  settings: TaskSettings | null; canRun: (p: AgentProfile) => boolean; useText: (p: AgentProfile) => string;
};
export type Surface = {
  snapshot: (includeArchived: boolean) => Pick<SidebarInput, "projects" | "name" | "chats" | "words">;
  refresh: () => void;
  write: (dir?: string) => void;
  chat: (id: string, menu?: HTMLElement) => void;
  menu: (dir: string, at: HTMLElement) => void;
  runtime: () => Runtime;
  enqueue: (job: Launch) => string;
  roots: () => TaskView[];
};
export type Workspace = {
  enabled: (host: string, dir: string, option: "memory" | "result") => boolean;
  enable: (host: string, dir: string, option: "memory" | "result", enabled: boolean) => void;
  trusted: (host: string, dir: string) => boolean;
  revoke: (host: string, dir: string) => void;
  archived: () => number;
  merge: (list: SidebarInput) => SidebarInput;
  route: (button: HTMLElement, dir: string, current: string) => boolean;
  options: () => HostView[];
  destination: (dir: string) => string;
  prefer: (dir: string, id: string) => void;
  runtime: (host: string) => Runtime | undefined;
  launch: (host: string, job: Launch, auto: boolean, memory: boolean) => Promise<boolean>;
};

export function combineSidebar(input: SidebarInput, sources: Source[], active: string, surfaces: ReadonlyMap<string, Pick<Surface, "snapshot">>): SidebarInput {
  const snapshots = new Map(sources.map((s) => [s.host, s.host === active ? input : surfaces.get(s.host)!.snapshot(Boolean(input.archived || input.find.trim()))]));
  const rows = sources.map((s) => {
    const list = snapshots.get(s.host)!;
    return { ...s, rows: list.projects.map(({ dir }) => ({ id: dir, name: list.name(dir), path: dir, live: 0, need: 0 })) };
  });
  const groups = groupProjects(rows);
  const here = sources.find((s) => s.host === active)!;
  const words = new Map<TaskView, string>();
  const chats = new Map<string, Chat[]>();
  for (const s of sources) {
    const list = snapshots.get(s.host)!;
    for (const p of list.projects) {
      const key = projectId(s, p.dir);
      const items = chats.get(key) ?? [];
      for (const c of list.chats(p.dir)) {
        items.push({ ...c, owner: s.host, environment: s.name });
        if (input.find.trim()) words.set(c.x, s.name + " " + list.words(c.x));
      }
      chats.set(key, items);
    }
  }
  const projects = [...groups.keys()].map((dir) => ({ dir, roots: [], lastAt: 0 }));
  return { ...input, projects, current: projectId(here, input.current), owner: active,
    name: (dir) => groups.get(dir)!.name, chats: (dir) => chats.get(dir) ?? [], words: (x) => words.get(x) ?? "" };
}
