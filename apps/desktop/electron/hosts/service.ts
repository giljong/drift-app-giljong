/**
 * The other computers this Drift works with: which there are, the connection to each, what is sent there and what comes
 * back. The tasks themselves belong to the host; here is only a copy of what was last seen, to look at while it is away.
 */
import type { IpcMain } from "electron";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import type { SavedSession } from "@drift/core";
import type { TasksChange, TasksState } from "../tasks/service";
import { FILE_PIECE, TASK_CHANNELS, type HostHello } from "../../src/shared/host-protocol";
import { applyPack, compare, type Compared } from "./apply";
import { MAX_BUNDLE, syncGit, topOf, havesOf, isRepo, git, makeBundle, receiveBundle, resultRef, type Received } from "./git-carry";
import { compareVersions, createInstaller, findPackage, CONNECT, type Probe } from "./install";
import { createHostLink, type HostLink, type LinkState } from "./link";
import { isSecretName, listFolder, unpack, writePack, type PackHead } from "./pack";
import { createReach, keepWslWorking, type SshSetup, type Way } from "./reach";

export type SentProject = { snapshot?: { commit: string; branch: string }; /** Over there. */ dir: string; /** Here. */ local: string; kind: "git" | "folder"; at: number };
type Kept = { id: string; name: string; kind: "ssh" | "wsl"; sessionId?: string; distro?: string; fingerprint?: string; hostId?: string; seenAt?: number; off?: true; projects: SentProject[] };
export type HostView = {
  hostId?: string;
  id: string; name: string; kind: "ssh" | "wsl"; address: string; sessionId?: string; fingerprint?: string;
  is: LinkState["is"]; error?: string; detail?: string; tries: number; seenAt?: number;
  app?: string; stays?: HostHello["stays"]; before?: HostHello["before"]; level?: "all" | "basic"; update?: "host" | "desktop";
  /** Counted from what was last seen. */
  busy: number; need: number; projects: SentProject[];
};
export type SendPlan = { kind: "git"; branch: string; changed: number; ignored: string[]; /** New and not committed, and they look like secrets: they stay here. */ secrets: string[] } | { kind: "folder"; files: number; bytes: number; left: { secrets: string[]; odd: string[]; tooBig: string[] } } | { error: string };
export type ReceiveResult = (Received & { kind: "git"; synced?: number | null; into: string; left: string[] }) | { ok: true; kind: "folder"; staged: string; into: string; files: Compared[]; gone: string[]; left: string[] } | { error: string; text?: string };

/** What a connected host has nothing to do with: it is done here, or not at all. */
const HERE = new Set(["tasks:pick-files", "tasks:open-output", "tasks:save-output"]);
const HOST_READS = new Set(["host:check", "host:folders", "host:term-watch", "host:term-leave", "host:term-take", "host:term-beat", "host:term-free", "host:term-type", "host:term-resize", "host:mobile", "host:mobile-act", "host:summary", "host:shutdown", "host:stop-task"]);
/** Shown by a program of this computer without running anything in it. */
const PLAIN_RE = /\.(png|jpe?g|gif|webp|pdf|txt|md|csv|log|json|mp4|mp3|wav)$/i;
const NEED = new Set(["waiting", "blocked", "failed", "done"]);

export type HostsDeps = {
  dir: () => string;
  sessions: () => SavedSession[];
  me: { id: string; name: string };
  app: string;
  /** Folders with packages of drift-host. */
  packages: () => string[];
  send: (channel: string, payload: unknown) => void;
  pickFiles: () => Promise<string[]>;
  pickPackage: () => Promise<string | null>;
  saveCopy: (file: string) => Promise<boolean>;
  openFile: (file: string) => Promise<boolean>;
  reveal: (file: string) => void;
  /** A page of a server over there, apart from the pages and sign-ins of this computer. */
  showWeb: (host: { id: string; name: string }, url: string) => Promise<void>;
  notice: (host: { id: string; name: string }, n: { taskId: string; title: string; kind: string }) => void;
  ssh?: SshSetup;
  waits?: number[];
};

const codeOf = (err: unknown): string => (err instanceof Error && /^[a-z_]+$/.test(err.message) ? err.message : "failed");

export function createHostsService(deps: HostsDeps) {
  const reach = createReach(deps.ssh);
  const installer = createInstaller(reach);
  const file = (): string => path.join(deps.dir(), "hosts.json");
  const own = (id: string, ...more: string[]): string => path.join(deps.dir(), id, ...more);
  let kept: Kept[] = [];
  /** Could not be read: it is not written over. */
  let unread = false;
  try {
    if (existsSync(file())) {
      const raw = JSON.parse(readFileSync(file(), "utf8")) as Kept[];
      kept = raw.filter((h) => h && typeof h.id === "string" && /^[\w-]+$/.test(h.id) && (h.kind === "ssh" || h.kind === "wsl")).map((h) => ({ ...h, projects: Array.isArray(h.projects) ? h.projects : [] }));
    }
  } catch { unread = true; }
  const links = new Map<string, HostLink>();
  const states = new Map<string, TasksState | null>();
  const forwards = new Map<string, { host: string; port: number; here: number; close: () => void }>();
  const staged = new Map<string, { host: string; source?: string; into: string; dir: string; head: PackHead; base: Record<string, string> }>();

  function write(to: string, text: string): void {
    mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    writeFileSync(`${to}.new`, text, { mode: 0o600 });
    renameSync(`${to}.new`, to);
  }
  const save = (): void => { if (!unread) write(file(), JSON.stringify(kept, null, 1)); };
  const find = (id: string): Kept | undefined => kept.find((h) => h.id === id);

  function wayOf(h: Kept): Way | null {
    if (h.kind === "wsl") return { kind: "wsl", distro: h.distro! };
    const session = deps.sessions().find((s) => s.id === h.sessionId);
    return session ? { kind: "ssh", session, knownHosts: own(h.id, "known_hosts") } : null;
  }

  // ── what was last seen ────────────────────────────────────────────────

  const tasksOnly = (l: unknown): boolean => Array.isArray(l) && l.every((t) => t && typeof t === "object" && typeof t.id === "string" && typeof t.rootId === "string");
  function stateOf(id: string): TasksState | null {
    if (!states.has(id)) {
      try { const s = JSON.parse(readFileSync(own(id, "seen.json"), "utf8")) as TasksState; states.set(id, tasksOnly(s?.tasks) ? s : null); } catch { states.set(id, null); }
    }
    return states.get(id)!;
  }
  const writing = new Map<string, NodeJS.Timeout>();
  function seen(id: string, s: TasksState): void {
    // It comes from another computer: what has another shape is not taken up.
    if (!tasksOnly(s?.tasks)) return;
    states.set(id, s);
    if (writing.has(id)) return;
    writing.set(id, setTimeout(() => { writing.delete(id); if (find(id) && states.get(id)) try { write(own(id, "seen.json"), JSON.stringify(states.get(id))); } catch { /* only a copy */ } }, 2000));
  }
  function noteChange(id: string, c: TasksChange): void {
    const s = stateOf(id);
    if (!s || !Array.isArray(c?.roots) || !c.roots.every((r) => r && tasksOnly(r.tasks))) return;
    const gone = new Set(c.roots.map((r) => r.id));
    seen(id, { ...s, ...c, tasks: [...s.tasks.filter((t) => !gone.has(t.rootId)), ...c.roots.flatMap((r) => r.tasks)], ...{ roots: undefined } } as TasksState);
  }

  function view(): HostView[] {
    return kept.map((h) => {
      const link = links.get(h.id)?.state();
      const roots = (stateOf(h.id)?.tasks ?? []).filter((t) => t.id === t.rootId && !t.archived);
      const session = h.kind === "ssh" ? deps.sessions().find((s) => s.id === h.sessionId) : undefined;
      return {
        id: h.id, name: h.name, kind: h.kind, address: h.kind === "wsl" ? h.distro! : session ? `${session.user}@${session.host}` : "", ...(h.sessionId ? { sessionId: h.sessionId } : {}), ...(h.fingerprint ? { fingerprint: h.fingerprint } : {}),
        is: link?.is ?? "off", error: h.kind === "ssh" && !session ? "no_session" : link?.error, detail: link?.detail, tries: link?.tries ?? 0, seenAt: link?.seenAt ?? h.seenAt,
        hostId: h.hostId, app: link?.hello?.app, stays: link?.hello?.stays, before: link?.hello?.before, level: link?.level,
        // The same form of talking does not mean the same program.
        update: link?.update ?? (link?.hello && compareVersions(link.hello.app, deps.app) < 0 ? "host" : undefined),
        busy: roots.filter((t) => ["running", "delegated", "checking"].includes(t.status)).length, need: roots.filter((t) => NEED.has(t.status) && t.status !== "done").length, projects: h.projects,
      };
    });
  }
  let telling: NodeJS.Timeout | undefined;
  const tell = (): void => { telling ??= setTimeout(() => { telling = undefined; deps.send("hosts:changed", view()); }, 50); };

  // ── the connection ────────────────────────────────────────────────────

  function linkOf(h: Kept): HostLink {
    const have = links.get(h.id);
    if (have) return have;
    let was: LinkState["is"] = "off";
    const link = createHostLink({
      open: () => {
        const way = wayOf(h);
        if (!way) throw new Error("no_session");
        return reach.open(way, CONNECT);
      },
      me: deps.me, app: deps.app, ...(deps.waits ? { waits: deps.waits } : {}),
      onState: (s) => {
        const came = s.is === "on" && was !== "on";
        if (was === "on" && s.is !== "on") { h.seenAt = s.seenAt; save(); drop(h.id); }
        was = s.is;
        if (came) void arrived(h, s);
        tell();
      },
      onEvent: (channel, payload) => {
        if (channel === "tasks:changed") { noteChange(h.id, payload as TasksChange); tell(); }
        if (channel === "host:notice") {
          const n = payload as { taskId?: unknown; title?: unknown; kind?: unknown };
          deps.notice({ id: h.id, name: h.name }, { taskId: String(n?.taskId ?? ""), title: String(n?.title ?? "").slice(0, 200), kind: String(n?.kind ?? "") });
        }
        // A session over there is no card here.
        if (channel !== "tasks:open") deps.send("hosts:event", { id: h.id, channel, payload });
      },
    });
    links.set(h.id, link);
    return link;
  }
  async function arrived(h: Kept, s: LinkState): Promise<void> {
    const id = s.hello!.host.id;
    // The same address, another data folder: what was known of the tasks is of somebody else's.
    if (h.hostId && h.hostId !== id) { h.projects = []; states.set(h.id, null); rmSync(own(h.id, "seen.json"), { force: true }); }
    h.hostId = id;
    h.seenAt = Date.now();
    save();
    if (s.level !== "all") return;
    try { seen(h.id, (await linkOf(h).call("tasks:state")) as TasksState); } catch { return; }
    deps.send("hosts:event", { id: h.id, channel: "host:fresh", payload: null });
    tell();
  }
  function drop(id: string): void {
    for (const [key, f] of forwards) if (f.host === id) { forwards.delete(key); f.close(); }
  }

  // ── files over the connection ─────────────────────────────────────────

  async function upload(link: HostLink, at: string): Promise<{ path: string } | { error: string }> {
    const size = statSync(at).size;
    const r = (await link.call("host:file-begin", { name: path.basename(at), size })) as { id: string } | { error: string };
    if ("error" in r) return r;
    const hash = createHash("sha256");
    for await (const piece of createReadStream(at, { highWaterMark: FILE_PIECE })) {
      hash.update(piece as Buffer);
      const p = (await link.call("host:file-piece", { id: r.id, data: (piece as Buffer).toString("base64") })) as { error?: string };
      if (p.error) return { error: p.error };
    }
    return (await link.call("host:file-end", { id: r.id, sha256: hash.digest("hex") })) as { path: string } | { error: string };
  }
  /** What really arrives is counted; the size that was announced is only a promise. */
  async function download(link: HostLink, offer: { id: string; size: number }, to: string, max = MAX_BUNDLE): Promise<{ ok: true } | { error: string }> {
    if (!Number.isInteger(offer.size) || offer.size < 0 || offer.size > max) return { error: "too_big" };
    mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    try { const s = statfsSync(path.dirname(to)); if (s.bavail * s.bsize < offer.size * 2 + 50 * 1024 * 1024) return { error: "disk_full" }; } catch { /* not known */ }
    const fd = openSync(to, "wx", 0o600);
    let got = 0;
    try {
      for (;;) {
        const r = (await link.call("host:file-read", { id: offer.id, at: got })) as { data?: string; end?: boolean; error?: string };
        if (r.error || typeof r.data !== "string") return { error: r.error ?? "damaged" };
        const bytes = Buffer.from(r.data, "base64");
        got += bytes.length;
        if (got > offer.size || (!bytes.length && !r.end)) return { error: "damaged" };
        writeSync(fd, bytes);
        if (r.end) return got === offer.size ? { ok: true } : { error: "damaged" };
      }
    } catch (err) {
      return { error: (err as NodeJS.ErrnoException).code === "ENOSPC" ? "disk_full" : err instanceof Error && /^[a-z_]+$/.test(err.message) ? err.message : "write_failed" };
    } finally {
      closeSync(fd);
    }
  }
  const tmp = (id: string): string => own(id, "tmp", randomUUID());

  /** One of the few things a remote task needs done on this side. */
  async function here(h: Kept, link: HostLink, channel: string, arg: { id?: unknown; file?: unknown }): Promise<unknown> {
    if (channel === "tasks:pick-files") {
      const out: Array<{ name: string; path: string; size: number }> = [];
      for (const f of await deps.pickFiles()) {
        const r = await upload(link, f);
        if ("error" in r) throw new Error(r.error);
        out.push({ name: path.basename(f), path: r.path, size: statSync(f).size });
      }
      return out;
    }
    const offer = (await link.call("host:output", { id: arg?.id, file: arg?.file })) as { id: string; size: number; name: string } | { error: string };
    if ("error" in offer) return false;
    const name = path.basename(String(offer.name ?? "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")) || "file";
    const to = path.join(tmp(h.id), name);
    const r = await download(link, offer, to);
    if ("error" in r) return false;
    if (channel === "tasks:save-output") {
      try { return await deps.saveCopy(to); } finally { rmSync(path.dirname(to), { recursive: true, force: true }); }
    }
    // Made on another computer by an AI: what could run is only shown in its folder.
    if (PLAIN_RE.test(name)) return deps.openFile(to);
    deps.reveal(to);
    return true;
  }

  /** Dropped onto a task of the host: it goes there first. */
  async function bring(id: string, files: string[]): Promise<{ files: Array<{ name: string; path: string }> } | { error: string }> {
    const h = find(id);
    if (!h) return { error: "not_found" };
    const link = linkOf(h);
    const out: Array<{ name: string; path: string }> = [];
    try {
      for (const f of files.slice(0, 20)) {
        if (!statSync(f).isFile()) return { error: "not_a_file" };
        const r = await upload(link, f);
        if ("error" in r) return r;
        out.push({ name: path.basename(f), path: r.path });
      }
      return { files: out };
    } catch (err) {
      return { error: codeOf(err) };
    }
  }

  async function call(id: string, channel: string, args: unknown[]): Promise<unknown> {
    const h = find(id);
    if (!h) throw new Error("not_found");
    const link = linkOf(h);
    if (channel === "tasks:state" && link.state().is !== "on") {
      const s = stateOf(id);
      if (s) return s;
      throw new Error("host_offline");
    }
    if (HERE.has(channel)) return here(h, link, channel, (args[0] ?? {}) as object);
    if (!TASK_CHANNELS.has(channel) && !HOST_READS.has(channel)) throw new Error("not_here");
    const r = await link.call(channel, ...args);
    if (channel === "tasks:state") { seen(id, r as TasksState); tell(); }
    return r;
  }

  // ── projects ──────────────────────────────────────────────────────────

  const baseFile = (h: Kept, dir: string): string => own(h.id, "base", `${createHash("sha256").update(dir).digest("hex").slice(0, 24)}.json`);

  /** What would go, before anything does. */
  async function planSend(local: string): Promise<SendPlan> {
    if (!existsSync(local)) return { error: "no_folder" };
    if (await isRepo(local)) {
      const [status, branch, ignored] = await Promise.all([git(local, ["status", "--porcelain", "-z", "--no-renames", "-uall"]), git(local, ["symbolic-ref", "--quiet", "--short", "HEAD"]), git(local, ["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"])]);
      if (!status.ok || !ignored.ok) return { error: "failed" };
      const lines = status.out.split("\0").filter((l) => /^.. /.test(l));
      const secrets = lines.filter((l) => /^(\?\?|A.)/.test(l)).map((l) => l.slice(3)).filter(isSecretName);
      return { kind: "git", branch: branch.out.trim(), changed: lines.length - secrets.length, secrets: secrets.slice(0, 50), ignored: ignored.out.split("\0").filter((f) => f && !f.endsWith("/")).slice(0, 50) };
    }
    const l = listFolder(local);
    if (l.more) return { error: "too_many" };
    const bytes = l.files.reduce((n, f) => n + f.size, 0);
    if (bytes > MAX_BUNDLE) return { error: "too_big" };
    return { kind: "folder", files: l.files.length, bytes, left: { secrets: l.secrets.slice(0, 50), odd: l.odd.slice(0, 50), tooBig: l.tooBig.slice(0, 50) } };
  }
  async function sendProject(id: string, o: { local: string; changes?: boolean; hostId?: string }): Promise<{ ok: true; dir: string } | { error: string; text?: string }> {
    const h = find(id);
    if (!h) return { error: "not_found" };
    const link = linkOf(h);
    if (link.state().is !== "on") return { error: "host_offline" };
    const matches = () => !o.hostId || (find(id) === h && o.hostId === h.hostId && link.state().is === "on");
    if (!matches()) return { error: "host_offline" };
    const plan = await planSend(o.local);
    if ("error" in plan) return plan;
    const at = path.join(tmp(id), "send");
    mkdirSync(path.dirname(at), { recursive: true, mode: 0o700 });
    try {
      let more: Record<string, unknown>;
      let snapshot: SentProject['snapshot'];
      let base: Record<string, string> | undefined;
      if (plan.kind === "git") {
        if (o.hostId && path.resolve((await topOf(o.local)) ?? ".") !== path.resolve(o.local)) return { error: "repo_root" };
        const ref = `refs/drift/send/${randomBytes(8).toString("hex")}`;
        const b = await makeBundle(o.local, at, ref, { changes: o.changes === true });
        if ("error" in b) return b;
        if (o.changes && !b.left.length) snapshot = { commit: b.commit, branch: b.branch };
        // Same source and destination only. A replacement clone at the same path
        // must not inherit the earlier repository's trust.
        let workspace: string | undefined;
        if (o.hostId) {
          const meta = statSync(path.join(o.local, ".git"), { bigint: true });
          workspace = createHash("sha256").update(JSON.stringify([deps.me.id, h.id, o.hostId, path.resolve(o.local),
            String(meta.dev), String(meta.ino), String(meta.birthtimeNs)])).digest("hex");
        }
        more = { ref, branch: b.branch, changes: b.changes, workspace };
      } else {
        const l = listFolder(o.local);
        base = Object.fromEntries(writePack(o.local, l.files, at).files.map((f) => [f.path, f.sha]));
        more = {};
      }
      if (!matches()) return { error: "host_offline" };
      const up = await upload(link, at);
      if ("error" in up) return up;
      const r = (await link.call("host:project-import", { file: up.path, kind: plan.kind, name: path.basename(o.local), ...more })) as { ok: true; dir: string } | { error: string; text?: string };
      if ("error" in r) return r;
      if (!matches()) return { error: "host_offline" };
      if (base) write(baseFile(h, r.dir), JSON.stringify(base));
      h.projects = [...h.projects.filter((p) => p.dir !== r.dir), { dir: r.dir, local: o.local, kind: plan.kind, snapshot, at: Date.now() }];
      save();
      tell();
      return { ok: true, dir: r.dir };
    } catch (err) {
      return { error: codeOf(err) };
    } finally {
      rmSync(path.dirname(at), { recursive: true, force: true });
    }
  }

  const leftOf = (o: { left?: unknown }): string[] => (Array.isArray(o.left) ? o.left.map(String).slice(0, 50) : []);
  /** `into`: the folder here, when the project did not come from this computer. */
  async function receive(id: string, taskId: string, into?: string, expected?: { hostId: string; dir: string; local: string; request: string; sync?: boolean }): Promise<ReceiveResult> {
    const h = find(id);
    const task = stateOf(id)?.tasks.find((t) => t.id === taskId);
    if (!h || !task) return { error: "not_found" };
    const link = linkOf(h);
    if (link.state().is !== "on") return { error: "host_offline" };
    const root = stateOf(id)!.tasks.find((t) => t.id === task.rootId) ?? task;
    // For a task that works in a copy of the project, the project is what was sent.
    // Linked worktrees share root.main, but each chat has its own sent snapshot.
    const dirs = [root.home, root.projectDir, root.project, root.main].filter((d): d is string => Boolean(d));
    const known = dirs.map(dir => h.projects.find(p => p.dir === dir)).find(p => p && existsSync(p.local));
    if (expected && (into || !known || expected.hostId !== h.hostId || expected.dir !== known.dir || expected.local !== known.local ||
      root.requestId !== expected.request || root.id !== taskId || root.status !== "done" || ![root.home, root.projectDir].includes(expected.dir))) return { error: "no_local" };
    const local = into ?? known?.local;
    if (!local) return { error: "no_local" };
    const repo = await isRepo(local);
    let base: Record<string, string> = {};
    if (!repo && known) try { base = JSON.parse(readFileSync(baseFile(h, known.dir), "utf8")) as Record<string, string>; } catch { /* everything counts as changed on both sides */ }
    const at = path.join(tmp(id), "in");
    const ref = resultRef(taskId);
    try {
      const offer = (await link.call("host:project-result", repo ? { id: taskId, ref, have: await havesOf(local) } : { id: taskId, base })) as { kind: "git" | "folder"; id: string; size: number; branch?: string; left?: string[] } | { error: string; text?: string };
      if ("error" in offer) return { error: String(offer.error), ...(offer.text ? { text: String(offer.text) } : {}) };
      if ((offer.kind === "git") !== repo) return { error: "other_kind" };
      const got = await download(link, offer, at);
      if ("error" in got) return got;
      if (repo) {
        const branch = expected ? taskId : String(offer.branch ?? taskId);
        const r = await receiveBundle(local, at, ref, { host: h.name, branch }, own(id, "quarantine"));
        if ("ok" in r && !known) { h.projects.push({ dir: dirs[0] ?? root.projectDir, local, kind: "git", at: Date.now() }); save(); }
        if ("error" in r) return r;
        const left = leftOf(offer);
        if (!expected?.sync) return { ...r, kind: "git", into: local, left };
        const base = known?.snapshot;
        const synced = base && !left.length && h.hostId === expected.hostId && find(id) === h
          ? await syncGit(local, base.commit, r.commit, base.branch).catch(() => null) : null;
        return { ...r, kind: "git", into: local, left, synced };
      }
      const key = randomUUID();
      const dir = own(id, "staged", key);
      const r = unpack(at, dir);
      if ("error" in r) return { error: r.error, ...(r.name ? { text: r.name } : {}) };
      staged.set(key, { host: id, source: known?.dir, into: local, dir, head: r.head, base });
      return { ok: true, kind: "folder", staged: key, into: local, ...compare(local, r.head, base), left: leftOf(offer) };
    } catch (err) {
      return { error: codeOf(err) };
    } finally {
      rmSync(path.dirname(at), { recursive: true, force: true });
    }
  }
  function takeFiles(key: string, only: string[] | null): ReturnType<typeof applyPack> | { ok: true; written: []; beside: []; kept: "" } | { error: string } {
    const s = staged.get(key);
    if (!s) return { error: "not_found" };
    const h = find(s.host);
    const keep = own(s.host, "replaced", new Date().toISOString().replace(/[:.]/g, "-"));
    try {
      if (!only) return { ok: true, written: [], beside: [], kept: "" };
      const r = applyPack(s.into, s.dir, s.head, s.base, { only, host: h?.name ?? "host", keep, there: listFolder(s.into).files.map((f) => f.path) });
      const known = h?.projects.find((p) => p.dir === s.source && p.local === s.into && p.kind === "folder");
      if ("ok" in r && h && known) {
        // From now on these are what both sides have.
        const next = { ...s.base };
        for (const f of s.head.files) if (only.includes(f.path)) next[f.path] = f.sha;
        write(baseFile(h, known.dir), JSON.stringify(next));
      }
      return r;
    } finally {
      // Refused or not, it can be asked for again.
      staged.delete(key);
      rmSync(s.dir, { recursive: true, force: true });
    }
  }

  // ── the list ──────────────────────────────────────────────────────────

  const sessionOf = (id: unknown): SavedSession | undefined => deps.sessions().find((s) => s.id === id);
  async function add(o: { kind?: unknown; sessionId?: unknown; distro?: unknown; name?: unknown; fingerprint?: unknown }): Promise<{ ok: true; id: string } | { error: string }> {
    if (unread) return { error: "list_unreadable" };
    const id = randomUUID().slice(0, 8);
    const h: Kept = { id, name: "", kind: o.kind === "wsl" ? "wsl" : "ssh", projects: [] };
    if (h.kind === "wsl") {
      if (!(await reach.distros()).includes(String(o.distro))) return { error: "not_found" };
      h.distro = String(o.distro);
      h.name = h.distro;
    } else {
      const s = sessionOf(o.sessionId);
      if (!s) return { error: "no_session" };
      const t = await reach.trust(s, String(o.fingerprint ?? ""), own(id, "known_hosts"));
      if ("error" in t) return t;
      Object.assign(h, { sessionId: s.id, fingerprint: String(o.fingerprint), name: s.name || s.host });
    }
    h.name = (String(o.name ?? "").replace(/[\x00-\x1f]/g, "").trim() || h.name).slice(0, 40);
    kept.push(h);
    save();
    tell();
    return { ok: true, id };
  }
  /** The other side showed another key, and the user says that this is right. */
  async function trustAgain(id: string, fingerprint: string): Promise<{ ok: true } | { error: string }> {
    const h = find(id);
    const s = sessionOf(h?.sessionId);
    if (!h || !s) return { error: "no_session" };
    const t = await reach.trust(s, fingerprint, own(id, "known_hosts"));
    if ("error" in t) return t;
    h.fingerprint = fingerprint;
    save();
    connect(id);
    return { ok: true };
  }
  function connect(id: string): void {
    const h = find(id);
    if (!h) return;
    if (h.off) { delete h.off; save(); }
    linkOf(h).connect();
  }
  function leave(id: string): void {
    const link = links.get(id);
    const h = find(id);
    if (h?.kind === "wsl" && h.distro && link?.state().is === "on") keepWslWorking(h.distro);
    link?.close();
  }
  function disconnect(id: string): void {
    const h = find(id);
    if (!h) return;
    h.off = true;
    save();
    leave(id);
  }
  const probe = async (id: string): Promise<(Probe & { package: string | null; app: string }) | { error: string; detail?: string }> => {
    const h = find(id);
    const way = h && wayOf(h);
    if (!way) return { error: "no_session" };
    const p = await installer.probe(way);
    return "error" in p ? p : { ...p, app: deps.app, package: findPackage(deps.packages(), `${p.system}-${p.arch}`, deps.app) };
  };
  async function install(id: string, from?: string): Promise<{ ok: true; version: string } | { error: string; detail?: string }> {
    const h = find(id);
    const way = h && wayOf(h);
    if (!h || !way) return { error: "no_session" };
    let at = from;
    if (!at) {
      const p = await probe(id);
      if ("error" in p) return p;
      if (!p.package) return { error: "no_package", detail: `drift-host-${deps.app}-${p.system}-${p.arch}.tar.gz` };
      at = p.package;
    }
    // It would start the old one again in the middle.
    links.get(id)?.close();
    let last = 0;
    const r = await installer.install(way, at, (share) => { if (share - last > 0.02 || share === 1) { last = share; deps.send("hosts:installing", { id, share }); } });
    if ("ok" in r || !h.off) connect(id);
    return r;
  }

  const api = {
    view,
    call,
    bring,
    connect,
    disconnect,
    planSend,
    sendProject,
    receive,
    takeFiles,
    add,
    trustAgain,
    probe,
    install,
    fingerprint: async (sessionId: string): Promise<{ type: string; sha256: string } | { error: string; detail?: string }> => { const s = sessionOf(sessionId); return s ? reach.fingerprint(s) : { error: "no_session" }; },
    distros: reach.distros,
    async back(id: string): Promise<{ ok: true } | { error: string; detail?: string }> {
      const h = find(id);
      const way = h && wayOf(h);
      if (!way) return { error: "not_found" };
      links.get(id)?.close();
      const r = await installer.back(way);
      connect(id);
      return r;
    },
    async removeProgram(id: string): Promise<boolean> {
      const h = find(id);
      const way = h && wayOf(h);
      if (!way) return false;
      disconnect(id);
      return installer.remove(way);
    },
    rename(id: string, name: string): void { const h = find(id); if (h && name.trim()) { h.name = name.replace(/[\x00-\x1f]/g, "").trim().slice(0, 40); save(); tell(); } },
    /** From this list only. The host and its work go on. */
    forget(id: string): void {
      if (!find(id)) return;
      leave(id);
      links.delete(id);
      drop(id);
      kept = kept.filter((h) => h.id !== id);
      save();
      states.delete(id);
      clearTimeout(writing.get(id));
      writing.delete(id);
      // Copies of files that were replaced here stay: they are the user's.
      for (const f of ["seen.json", "known_hosts", "tmp", "staged", "quarantine", "base"]) rmSync(own(id, f), { recursive: true, force: true });
      tell();
    },
    /** The address here of a server that runs over there. */
    async open(id: string, url: string): Promise<{ url: string } | { error: string; detail?: string }> {
      const h = find(id);
      const way = h && wayOf(h);
      let u: URL;
      try { u = new URL(url); } catch { return { error: "bad_address" }; }
      if (!/^https?:$/.test(u.protocol) || !/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(u.hostname)) return { error: "bad_address" };
      if (!way) return { error: "no_session" };
      const port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
      const key = `${id}:${port}`;
      let f = forwards.get(key);
      if (!f) {
        const r = await reach.forward(way, port);
        if ("error" in r) return r;
        f = { host: id, port, here: r.port, close: r.close };
        forwards.set(key, f);
        void r.over.then(() => forwards.delete(key));
      }
      u.hostname = "localhost";
      u.port = String(f.here);
      return { url: u.href };
    },
    shut(id: string): void { drop(id); },
    /** Those that were not switched off come back by themselves. */
    start(): void { for (const h of kept) if (!h.off) connect(h.id); },
    /** After sleep a connection may be dead without knowing. */
    wake(): void { for (const [id, l] of links) if (!find(id)?.off && l.state().is === "lost") l.connect(); },
    dispose(): void {
      for (const id of links.keys()) leave(id);
      for (const id of kept.map((h) => h.id)) { drop(id); rmSync(own(id, "tmp"), { recursive: true, force: true }); rmSync(own(id, "staged"), { recursive: true, force: true }); }
      for (const [id, t] of writing) { clearTimeout(t); if (states.get(id)) try { write(own(id, "seen.json"), JSON.stringify(states.get(id))); } catch { /* only a copy */ } }
      writing.clear();
      clearTimeout(telling);
    },
  };

  function registerIpc(ipc: Pick<IpcMain, "handle">): void {
    const s = (x: unknown): string => String(x ?? "");
    ipc.handle("hosts:view", () => view());
    ipc.handle("hosts:distros", () => api.distros());
    ipc.handle("hosts:fingerprint", (_e, id) => api.fingerprint(s(id)));
    ipc.handle("hosts:add", (_e, o) => add((o ?? {}) as object));
    ipc.handle("hosts:trust", (_e, id, fp) => trustAgain(s(id), s(fp)));
    ipc.handle("hosts:probe", (_e, id) => probe(s(id)));
    ipc.handle("hosts:install", async (_e, id, pick) => {
      const from = pick ? await deps.pickPackage() : undefined;
      return from === null ? { error: "cancelled" } : install(s(id), from);
    });
    ipc.handle("hosts:back", (_e, id) => api.back(s(id)));
    ipc.handle("hosts:remove-program", (_e, id) => api.removeProgram(s(id)));
    ipc.handle("hosts:rename", (_e, id, name) => api.rename(s(id), s(name)));
    ipc.handle("hosts:forget", (_e, id) => api.forget(s(id)));
    ipc.handle("hosts:connect", (_e, id) => connect(s(id)));
    ipc.handle("hosts:disconnect", (_e, id) => disconnect(s(id)));
    // Electron would wrap the message of an error in words of its own.
    ipc.handle("hosts:call", (_e, id, channel, args) => call(s(id), s(channel), Array.isArray(args) ? args : []).then((value) => ({ value }), (err: unknown) => ({ error: err instanceof Error ? err.message : "failed" })));
    ipc.handle("hosts:bring", (_e, id, files) => bring(s(id), Array.isArray(files) ? files.map(s) : []));
    ipc.handle("hosts:plan-send", (_e, local) => planSend(s(local)));
    ipc.handle("hosts:send-project", (_e, id, o) => sendProject(s(id), { local: s((o as { local?: unknown })?.local), hostId: s((o as { hostId?: unknown })?.hostId), changes: (o as { changes?: unknown })?.changes === true }));
    ipc.handle("hosts:receive", (_e, id, taskId, into, expected) => receive(s(id), s(taskId), into ? s(into) : undefined, expected));
    ipc.handle("hosts:take-files", (_e, key, only) => takeFiles(s(key), Array.isArray(only) ? only.map(s) : null));
    ipc.handle("hosts:open", async (_e, id, url) => {
      const r = await api.open(s(id), s(url));
      if ("error" in r) return r;
      const h = find(s(id))!;
      await deps.showWeb({ id: h.id, name: h.name }, r.url);
      return { ok: true };
    });
  }
  return { ...api, registerIpc };
}
export type HostsService = ReturnType<typeof createHostsService>;
