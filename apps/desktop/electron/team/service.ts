import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { io, type Socket } from "socket.io-client";
import type { RequestList } from "../../src/shared/task-origin";
import type { Task } from "../../src/shared/task-core";
import {
  applyPage, asRequests, cleanServerUrl, emptyCopy, enqueue, rebase, runStateOf, untouched, withPending, withTask,
  type ExternalProject, type LoginResult, type Op, type OpBody, type RunState, type ServerInfo, type SessionInfo, type SyncPage, type TaskInput, type TeamActivity, type TeamCopy, type TeamLinkState,
  type TeamNotice, type TeamRef, type TeamTask, type User, type Workspace,
} from "../../src/shared/team-sync";
import type { SecretStore } from "../secret-store";
import { createApi, TeamError, type Fetch } from "./api";
import { browserSignIn } from "./sign-in";

/** What this app understands; a server that speaks another version is left alone. */
const PROTOCOL = 1;
const RETRY_S = [1, 2, 5, 10, 20, 30];
/** Without the live channel (some proxies block it) the server is asked this often. */
const POLL_MS = 20_000;

type Account = { url: string; info: ServerInfo; user: User | null };
/** Kept per server and person: changes made as one person are never sent as another. */
type Store = { copies: TeamCopy[]; ops: Op[]; /** Last run state handed over, per run. */ sent: Record<string, RunState>; notices: TeamNotice[]; noticeAt: number; syncedAt: number | null };

export type TeamView = {
  /** null: no team server was set up. Nothing personal depends on one. */
  server: (Pick<ServerInfo, "name" | "version" | "auth" | "maxFileBytes" | "features"> & { url: string }) | null;
  user: User | null;
  link: TeamLinkState;
  workspaces: TeamCopy[];
  online: Record<string, string[]>;
  notices: TeamNotice[];
  /** Own changes the server does not have yet, and those it refused. */
  waiting: number;
  refused: Op[];
  syncedAt: number | null;
};
export type Failure = { error: string; message?: string };
export type SignIn =
  | { how: "password"; email: string; password: string }
  | { how: "join"; code: string; email: string; name: string; password: string }
  | { how: "reset"; code: string; password: string }
  | { how: "sso"; code?: string };
/** A change made by the user. Everything in it is meant for the team. */
export type TeamChange = { workspaceId: string } & (
  | Extract<OpBody, { kind: "task" | "message" }>
  | { kind: "edit"; taskId: string; body: Extract<OpBody, { kind: "edit" }>["body"] }
  | { kind: "result"; taskId: string; text: string; files?: string[]; agent?: string | null }
);

type Deps = {
  dir: () => string;
  secrets: SecretStore;
  fetch: Fetch;
  /** Name of this computer, shown in the person's own list of sign-ins. */
  device: () => string;
  /** Certificates of the organisation, for the live channel. */
  ca?: () => string[];
  openExternal: (url: string) => void;
  changed: (view: TeamView) => void;
  notify: (n: { title: string; body: string; workspaceId: string; taskId: string | null }) => void;
  /** Requests as they are now, for the personal tasks made from them. */
  onRequests: (list: RequestList) => void;
};

export function createTeamService(deps: Deps) {
  const read = <T>(file: string): T | null => {
    try {
      return JSON.parse(readFileSync(path.join(deps.dir(), file), "utf8")) as T;
    } catch {
      return null;
    }
  };
  const write = (file: string, value: unknown): void => {
    mkdirSync(deps.dir(), { recursive: true });
    const tmp = path.join(deps.dir(), `${file}.tmp`);
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    renameSync(tmp, path.join(deps.dir(), file));
  };
  const blank = (): Store => ({ copies: [], ops: [], sent: {}, notices: [], noticeAt: 0, syncedAt: null });
  const keyOf = (a: Account): string => createHash("sha256").update(`${a.url}\n${a.user?.id}`).digest("hex").slice(0, 20);
  const outbox = (op: string): string => path.join(deps.dir(), "outbox", op);

  let account = read<Account>("account.json");
  let store = account?.user ? { ...blank(), ...read<Store>(`${keyOf(account)}.json`) } : blank();
  let token = "";
  let link: TeamLinkState = { state: "connecting" };
  let online: Record<string, string[]> = {};
  let socket: Socket | null = null;
  /** Counts sign-ins and sign-outs: an answer that belongs to an earlier one is dropped. */
  let era = 0;
  let checked = false;
  let running = false;
  let fails = 0;
  let timer: NodeJS.Timeout | null = null;
  let saver: NodeJS.Timeout | null = null;
  let teller: NodeJS.Timeout | null = null;
  let signingIn: AbortController | null = null;
  const todo = { all: true, notices: false, spaces: new Set<string>() };

  let api = createApi(deps.fetch, account?.url ?? "", () => token);

  // ── keeping and showing ───────────────────────────────────────────────

  function flushSave(): void {
    if (saver) clearTimeout(saver);
    saver = null;
    if (account?.user) write(`${keyOf(account)}.json`, store);
  }
  function touch(): void {
    saver ??= setTimeout(flushSave, 300);
    teller ??= setTimeout(() => {
      teller = null;
      deps.changed(view());
    }, 60);
  }
  function view(): TeamView {
    const me = account?.user?.id ?? "";
    return {
      server: account ? { url: account.url, name: account.info.name, version: account.info.version, auth: account.info.auth, maxFileBytes: account.info.maxFileBytes, features: account.info.features ?? [] } : null,
      user: account?.user ?? null,
      link,
      workspaces: store.copies.map((c) => withPending(c, store.ops, me)),
      online: link.state === "online" ? online : {},
      notices: store.notices,
      waiting: store.ops.filter((o) => !o.failed).length,
      refused: store.ops.filter((o) => o.failed),
      syncedAt: store.syncedAt,
    };
  }
  function setLink(next: TeamLinkState): void {
    if (JSON.stringify(next) === JSON.stringify(link)) return;
    link = next;
    touch();
  }
  const copyOf = (w: string): TeamCopy | undefined => store.copies.find((c) => c.id === w);
  const putCopy = (c: TeamCopy): void => {
    store.copies = store.copies.map((x) => (x.id === c.id ? c : x));
    touch();
  };
  const nameOf = (w: string, userId: string): string => copyOf(w)?.members.find((m) => m.id === userId)?.name ?? "?";

  // ── the connection ────────────────────────────────────────────────────

  function kick(ms = 0): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), ms);
  }
  const failure = (err: unknown): Failure => (err instanceof TeamError ? { error: err.code, message: err.message } : { error: "internal", message: (err as Error).name });

  /** The session is over. Own changes stay, for when the same person signs in again. */
  function signedOut(why: "expired" | "disabled"): void {
    closeSocket();
    token = "";
    void deps.secrets.set("team-session", "");
    if (why === "disabled") wipe();
    setLink({ state: "signed_out", why });
  }
  /** Takes the team's data off this computer. */
  function wipe(): void {
    for (const o of store.ops) rmSync(outbox(o.id), { recursive: true, force: true });
    store = blank();
    if (saver) clearTimeout(saver);
    saver = null;
    if (account?.user) rmSync(path.join(deps.dir(), `${keyOf(account)}.json`), { force: true });
  }

  function noteFailure(err: unknown): void {
    const code = err instanceof TeamError ? err.code : "server";
    if (code === "signed_out") return signedOut("expired");
    todo.all = true;
    // It may come back as another version.
    checked = false;
    setLink({ state: "offline", why: code === "network" ? "network" : code === "unavailable" ? "database" : "server" });
    kick(RETRY_S[Math.min(fails++, RETRY_S.length - 1)]! * 1000);
  }

  async function syncSpace(w: string, now: number): Promise<void> {
    const copy = copyOf(w);
    if (!copy) return;
    const page = await api.call<SyncPage>("GET", `/api/workspaces/${w}/sync?since=${copy.seq}`, undefined, { ms: 60_000 });
    if (now !== era) return;
    // The copy may have moved while the answer was under way.
    const next = applyPage(copyOf(w) ?? copy, page);
    putCopy(next);
    deps.onRequests(asRequests(next, account!.user!.id, Date.now()));
  }

  async function loadNotices(now: number): Promise<void> {
    const list = await api.call<TeamNotice[]>("GET", "/api/notices");
    if (now !== era) return;
    const fresh = store.noticeAt ? list.filter((n) => !n.read && n.at > store.noticeAt) : [];
    store.notices = list;
    store.noticeAt = Math.max(store.noticeAt, 1, ...list.map((n) => n.at));
    touch();
    for (const n of fresh.slice(0, 5)) deps.notify({ title: `${nameOf(n.workspaceId, n.actor.userId)}${n.actor.agent ? ` · ${n.actor.agent}` : ""}`, body: n.text, workspaceId: n.workspaceId, taskId: n.taskId });
  }

  /** Brings both sides up to date. Only one at a time; what comes up meanwhile is done right after. */
  async function run(): Promise<void> {
    if (!account?.user || !token || running) return;
    running = true;
    const now = era;
    try {
      do {
        const all = todo.all;
        const spaces = [...todo.spaces];
        const news = todo.notices || all;
        todo.all = todo.notices = false;
        todo.spaces.clear();
        if (!checked) {
          const info = await api.call<ServerInfo>("GET", "/api/info");
          if (now !== era) return;
          if (info.protocol !== PROTOCOL) {
            closeSocket();
            setLink({ state: "outdated" });
            return kick(10 * 60_000);
          }
          account = { ...account, info };
          write("account.json", account);
          checked = true;
        }
        if (all) {
          const me = await api.call<{ user: User; workspaces: Workspace[] }>("GET", "/api/me");
          if (now !== era) return;
          account = { ...account, user: me.user };
          write("account.json", account);
          // Workspaces the person no longer belongs to disappear from here, too.
          store.copies = me.workspaces.map((w) => copyOf(w.id) ?? emptyCopy(w.id, w.name));
          if (!socket) connect();
        }
        for (const w of all ? store.copies.map((c) => c.id) : spaces) await syncSpace(w, now);
        if (now !== era) return;
        if (news) await loadNotices(now);
        if (now !== era) return;
        await flush(now);
        if (now !== era) return;
        store.syncedAt = Date.now();
        fails = 0;
        setLink({ state: "online" });
        touch();
      } while (todo.all || todo.notices || todo.spaces.size || store.ops.some((o) => !o.failed));
      if (!socket?.connected) {
        todo.all = true;
        kick(POLL_MS);
      }
    } catch (err) {
      if (now === era) noteFailure(err);
    } finally {
      running = false;
      if (now !== era) kick();
    }
  }

  function connect(): void {
    const u = new URL(account!.url);
    const now = era;
    const s = io(u.origin, {
      path: `${u.pathname.replace(/\/$/, "")}/socket.io`,
      transports: ["websocket"],
      auth: { token },
      forceNew: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 15_000,
      ...(u.protocol === "https:" && deps.ca ? { ca: deps.ca() } : {}),
    });
    socket = s;
    const on = (ev: string, fn: (p: never) => void): void => void s.on(ev, (p?: unknown) => void (now === era && fn(p as never)));
    on("connect", () => { todo.all = true; kick(); });
    on("disconnect", () => {
      online = {};
      todo.all = true;
      kick(300);
    });
    on("connect_error", () => {
      if (link.state !== "online") return;
      todo.all = true;
      kick(1000);
    });
    on("changed", (p: { workspaceId: string }) => { todo.spaces.add(p.workspaceId); kick(); });
    on("notice", () => { todo.notices = true; kick(); });
    on("me", () => { todo.all = true; kick(); });
    on("presence", (p: { workspaceId: string; online: string[] }) => { online[p.workspaceId] = p.online; touch(); });
    on("signed_out", (p: { reason: string }) => { era++; signedOut(p.reason === "disabled" ? "disabled" : "expired"); });
  }
  function closeSocket(): void {
    socket?.removeAllListeners();
    socket?.disconnect();
    socket = null;
    online = {};
  }

  // ── own changes ───────────────────────────────────────────────────────

  function queue(workspaceId: string, body: OpBody, id: string = randomUUID()): void {
    store.ops = enqueue(store.ops, { ...body, id, workspaceId, at: Date.now() });
    touch();
    // Not lost when the app is closed right away.
    flushSave();
    if (link.state === "online") kick();
  }

  async function send(op: Op): Promise<TeamTask | null> {
    const at = `/api/workspaces/${op.workspaceId}`;
    if (op.kind === "task") return api.call("POST", `${at}/tasks`, op.body);
    if (op.kind === "message") return api.call("POST", `${at}/messages`, op.body).then(() => null);
    if (op.kind === "run") {
      const url = `${at}/tasks/${op.taskId}/run`;
      // A run that began and ended offline still has to begin on the server.
      if (op.starts && op.body.state !== "working") await api.call("POST", url, { ...op.body, state: "working" });
      return api.call("POST", url, op.body);
    }
    if (op.kind === "result") {
      for (const f of op.files) {
        if (!existsSync(f.path)) throw new TeamError("bad_request", `${f.name}: file is gone`);
        await api.call("PUT", `${at}/files/${f.id}`, readFileSync(f.path), { headers: { "x-file-name": encodeURIComponent(f.name) }, ms: 300_000 });
      }
      await api.call("POST", `${at}/tasks/${op.taskId}/results`, op.body);
      return null;
    }
    let version = op.base;
    for (let n = 0; ; n++) {
      try {
        return await api.call("PATCH", `${at}/tasks/${op.taskId}`, { ...op.body, version });
      } catch (err) {
        const current = err instanceof TeamError && err.code === "conflict" ? (err.current as TeamTask) : null;
        if (!current || n >= 3 || !untouched(op, current)) throw err;
        version = current.version;
      }
    }
  }

  /** Sends what waits, in the order it was done. Stops at the first sign that the server is away. */
  async function flush(now: number): Promise<void> {
    for (let op = store.ops.find((o) => !o.failed); op; op = store.ops.find((o) => !o.failed)) {
      const sent = op;
      try {
        const answer = await send(sent);
        if (now !== era) return;
        // A newer form of the same change may have arrived meanwhile; that one still has to go.
        store.ops = store.ops.filter((o) => o !== sent);
        if (sent.kind === "run") store.ops = store.ops.map((o) => (o.kind === "run" && o.body.id === sent.body.id ? { ...o, starts: false } : o));
        if (answer) {
          store.ops = rebase(store.ops, sent, answer);
          const copy = copyOf(sent.workspaceId);
          if (copy) putCopy(withTask(copy, answer));
        } else todo.spaces.add(sent.workspaceId);
        if (sent.kind === "result") rmSync(outbox(sent.id), { recursive: true, force: true });
      } catch (err) {
        if (now !== era) return;
        if (!(err instanceof TeamError) || err.later || err.code === "signed_out") throw err;
        // Late news of a run somebody else has taken over says nothing any more.
        if (sent.kind === "run" && !sent.starts) store.ops = store.ops.filter((o) => o.id !== sent.id);
        else {
          const failed = { error: err.code as NonNullable<Op["failed"]>["error"], message: err.message, ...(err.current ? { current: err.current as TeamTask } : {}) };
          store.ops = store.ops.map((o) => (o.id === sent.id ? { ...o, failed } : o));
        }
      }
      touch();
    }
  }

  /** The user's answer to a refused change: once more on what is there now, or not at all. */
  function settle(id: string, again: boolean): void {
    const op = store.ops.find((o) => o.id === id && o.failed);
    if (!op) return;
    if (!again) {
      store.ops = store.ops.filter((o) => o !== op);
      rmSync(outbox(op.id), { recursive: true, force: true });
    } else {
      const { failed, ...rest } = op;
      const next = rest as Op;
      const current = failed!.current ?? copyOf(op.workspaceId)?.tasks.find((t) => "taskId" in op && t.id === op.taskId);
      if (next.kind === "edit" && current) {
        next.base = current.version;
        next.was = pick(current, Object.keys(next.body));
      }
      if (next.kind === "run") next.body = { ...next.body, takeOver: true };
      store.ops = store.ops.map((o) => (o === op ? next : o));
    }
    touch();
    if (link.state === "online") kick();
  }
  const pick = (t: TeamTask, keys: string[]): Partial<TeamTask> => Object.fromEntries(keys.filter((k) => k !== "agent").map((k) => [k, t[k as keyof TeamTask]]));

  function change(c: TeamChange): { ok: true; waiting: boolean } | Failure {
    if (!account?.user || !copyOf(c.workspaceId)) return { error: "not_found" };
    if (c.kind === "edit") {
      const copy = withPending(copyOf(c.workspaceId)!, store.ops, account.user.id);
      const t = copy.tasks.find((x) => x.id === c.taskId);
      if (!t) return { error: "not_found" };
      queue(c.workspaceId, { kind: "edit", taskId: c.taskId, body: c.body, base: t.version, was: pick(t, Object.keys(c.body)) });
    } else if (c.kind === "result") {
      const id = randomUUID();
      const files: Extract<OpBody, { kind: "result" }>["files"] = [];
      try {
        for (const from of c.files ?? []) {
          if (statSync(from).size > account.info.maxFileBytes) throw new TeamError("too_large", path.basename(from));
          const f = { id: randomUUID(), name: path.basename(from), path: path.join(outbox(id), String(files.length)) };
          // What the user looked at is what goes out, even when that happens much later.
          mkdirSync(outbox(id), { recursive: true });
          copyFileSync(from, f.path);
          files.push(f);
        }
      } catch (err) {
        rmSync(outbox(id), { recursive: true, force: true });
        return err instanceof TeamError ? failure(err) : { error: "file" };
      }
      queue(c.workspaceId, { kind: "result", taskId: c.taskId, body: { id: randomUUID(), text: c.text, fileIds: files.map((f) => f.id), agent: c.agent ?? null }, files }, id);
    } else if (c.kind === "task") queue(c.workspaceId, { kind: "task", body: c.body });
    else queue(c.workspaceId, { kind: "message", body: c.body });
    return { ok: true, waiting: link.state !== "online" };
  }

  // ── personal tasks made from team tasks ───────────────────────────────

  /**
   * Before a personal AI starts on a team task. Whoever can be asked is asked; without a
   * connection the work starts anyway, and the user hears later if someone else was first.
   */
  async function claim(ref: TeamRef, agent: string, takeOver = false): Promise<{ ok: true } | (Failure & { by?: string })> {
    if (!account?.user || !copyOf(ref.workspaceId)) return { ok: true };
    const body = { id: ref.runId, agent, state: "working" as const, ...(takeOver ? { takeOver } : {}) };
    store.sent[ref.runId] = "working";
    if (link.state === "online" && !store.ops.some((o) => o.kind === "task" && o.body.id === ref.taskId)) {
      try {
        const t = await api.call<TeamTask>("POST", `/api/workspaces/${ref.workspaceId}/tasks/${ref.taskId}/run`, body, { ms: 5000 });
        const copy = copyOf(ref.workspaceId);
        if (copy) putCopy(withTask(copy, t));
        return { ok: true };
      } catch (err) {
        if (err instanceof TeamError && !err.later && err.code !== "signed_out") {
          delete store.sent[ref.runId];
          const run = (err.current as TeamTask | undefined)?.run;
          return { ...failure(err), ...(run ? { by: `${nameOf(ref.workspaceId, run.userId)} · ${run.agent}` } : {}) };
        }
      }
    }
    queue(ref.workspaceId, { kind: "run", taskId: ref.taskId, body, starts: true });
    return { ok: true };
  }
  function tellRun(ref: TeamRef, agent: string, state: RunState): void {
    if (!copyOf(ref.workspaceId) || store.sent[ref.runId] === state) return;
    store.sent[ref.runId] = state;
    queue(ref.workspaceId, { kind: "run", taskId: ref.taskId, body: { id: ref.runId, agent, state } });
  }
  /** Personal tasks changed. Their state is all that goes out; words and files only by the user's own hand. */
  function noteTasks(roots: Task[], agentName: (t: Task) => string): void {
    for (const t of roots) if (t.origin?.team && store.sent[t.origin.team.runId]) tellRun(t.origin.team, agentName(t), runStateOf(t));
  }

  // ── signing in and out ────────────────────────────────────────────────

  async function probe(raw: string): Promise<{ url: string; info: ServerInfo } | Failure> {
    const url = cleanServerUrl(raw);
    if (!url) return { error: "bad_address" };
    try {
      const info = await createApi(deps.fetch, url, () => "").call<ServerInfo>("GET", "/api/info", undefined, { ms: 8000 });
      if (typeof info?.protocol !== "number" || !info.auth) return { error: "not_drift" };
      return info.protocol === PROTOCOL ? { url, info } : { error: "outdated" };
    } catch (err) {
      return failure(err);
    }
  }

  async function signIn(raw: string, p: SignIn): Promise<{ ok: true } | Failure> {
    const found = await probe(raw);
    if ("error" in found) return found;
    if (!(await deps.secrets.available())) return { error: "no_secret_store" };
    const { call } = createApi(deps.fetch, found.url, () => "");
    const device = deps.device();
    signingIn?.abort();
    const mine = (signingIn = new AbortController());
    let r: LoginResult;
    try {
      if (p.how === "password") r = await call("POST", "/api/auth/login", { email: p.email, password: p.password, device });
      else if (p.how === "join") r = await call("POST", "/api/auth/join", { code: p.code, email: p.email, name: p.name, password: p.password, device });
      else if (p.how === "reset") r = await call("POST", "/api/auth/reset", { code: p.code, password: p.password, device });
      else {
        const back = await browserSignIn({ begin: (b) => call("POST", "/api/auth/oidc/start", { ...b, ...(p.code ? { code: p.code } : {}) }), open: deps.openExternal, signal: mine.signal });
        if ("error" in back) return back;
        r = await call("POST", "/api/auth/oidc/finish", { ...back, device });
      }
    } catch (err) {
      if (err instanceof TeamError && err.code === "account_disabled" && account?.url === found.url && p.how === "password" && p.email.trim().toLowerCase() === account.user?.email.toLowerCase()) signedOut("disabled");
      return failure(err);
    } finally {
      if (signingIn === mine) signingIn = null;
    }
    // One sign-in at a time: the one before ends on its server as well.
    if (token && account) void api.call("POST", "/api/auth/logout", {}, { ms: 3000 }).catch(() => undefined);
    flushSave();
    era++;
    closeSocket();
    account = { url: found.url, info: found.info, user: r.user };
    token = r.token;
    await deps.secrets.set("team-session", token);
    api = createApi(deps.fetch, found.url, () => token);
    store = { ...blank(), ...read<Store>(`${keyOf(account)}.json`) };
    store.copies = r.workspaces.map((w) => copyOf(w.id) ?? emptyCopy(w.id, w.name));
    write("account.json", account);
    checked = true;
    fails = 0;
    todo.all = true;
    link = { state: "connecting" };
    touch();
    kick();
    return { ok: true };
  }

  /** Signs out by the user's wish: the team's data leaves this computer, unsent changes too. */
  async function signOut(forget = false): Promise<void> {
    signingIn?.abort();
    if (token) await api.call("POST", "/api/auth/logout", {}, { ms: 3000 }).catch(() => undefined);
    era++;
    closeSocket();
    if (timer) clearTimeout(timer);
    token = "";
    void deps.secrets.set("team-session", "");
    wipe();
    if (forget) {
      account = null;
      rmSync(path.join(deps.dir(), "account.json"), { force: true });
    } else if (account) {
      account = { ...account, user: null };
      write("account.json", account);
    }
    link = { state: "connecting" };
    deps.changed(view());
  }

  // ── things that need the server now ───────────────────────────────────

  const at = (w: string): string => `/api/workspaces/${w}`;
  const asks = {
    invite: (p: { workspaceId: string }) => api.call<{ code: string; expiresAt: number }>("POST", `${at(p.workspaceId)}/invites`, {}),
    accept: (p: { code: string }) => api.call("POST", "/api/invites/accept", { code: p.code }),
    createWorkspace: (p: { id: string; name: string }) => api.call("POST", "/api/workspaces", { id: p.id, name: p.name }),
    renameWorkspace: (p: { workspaceId: string; name: string }) => api.call("PATCH", at(p.workspaceId), { name: p.name }),
    removeMember: (p: { workspaceId: string; userId: string }) => api.call("DELETE", `${at(p.workspaceId)}/members/${p.userId}`),
    createProject: (p: { workspaceId: string; id: string; name: string }) => api.call("POST", `${at(p.workspaceId)}/projects`, { id: p.id, name: p.name }),
    editProject: (p: { workspaceId: string; id: string; version: number; name?: string; archived?: boolean; links?: ExternalProject[] }) =>
      api.call("PATCH", `${at(p.workspaceId)}/projects/${p.id}`, { version: p.version, ...(p.name === undefined ? {} : { name: p.name }), ...(p.archived === undefined ? {} : { archived: p.archived }), ...(p.links === undefined ? {} : { links: p.links }) }),
    /** A task for an issue of another service. Asked for at once and not queued: the server may answer with one that is there. */
    importTask: async (p: { workspaceId: string; body: TaskInput }): Promise<TeamTask> => {
      const t = await api.call<TeamTask>("POST", `${at(p.workspaceId)}/tasks`, p.body);
      const copy = copyOf(p.workspaceId);
      if (copy) putCopy(withTask(copy, t));
      return t;
    },
    profile: (p: { name: string }) => api.call<User>("PATCH", "/api/me", { name: p.name }),
    password: (p: { old: string; next: string }) => api.call("POST", "/api/me/password", { old: p.old, next: p.next }),
    sessions: () => api.call<SessionInfo[]>("GET", "/api/me/sessions"),
    endSession: (p: { id: string }) => api.call("DELETE", `/api/me/sessions/${encodeURIComponent(p.id)}`),
    readNotices: (p: { ids: string[] | "all" }) => api.call("POST", "/api/notices/read", { ids: p.ids }),
    history: (p: { workspaceId: string; taskId?: string; userId?: string; before?: number }) =>
      api.call<TeamActivity[]>("GET", `${at(p.workspaceId)}/activity?${new URLSearchParams(Object.entries({ taskId: p.taskId, userId: p.userId, before: p.before }).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])))}`),
  };
  async function ask(what: string, p: unknown): Promise<{ ok: true; value: unknown } | Failure> {
    if (!account?.user || !token) return { error: "signed_out" };
    if (!Object.hasOwn(asks, what)) return { error: "bad_request" };
    const now = era;
    try {
      const value = await (asks[what as keyof typeof asks] as (p: unknown) => Promise<unknown>)(p ?? {});
      if (now === era) {
        todo.all = true;
        kick();
      }
      return { ok: true, value };
    } catch (err) {
      if (now === era && err instanceof TeamError && (err.later || err.code === "signed_out") && err.code !== "too_many_tries") noteFailure(err);
      return failure(err);
    }
  }
  async function download(workspaceId: string, fileId: string): Promise<Buffer | Failure> {
    try {
      return await api.download(`${at(workspaceId)}/files/${encodeURIComponent(fileId)}`);
    } catch (err) {
      return failure(err);
    }
  }

  if (account?.user) {
    const mine = era;
    void deps.secrets.ready().then(() => {
      // Signed in or out by hand meanwhile.
      if (era !== mine || token) return;
      token = deps.secrets.get("team-session");
      if (token) kick();
      else setLink({ state: "signed_out", why: "expired" });
    });
  }

  return {
    view, probe, signIn, signOut, change, settle, claim, noteTasks, ask, download,
    /** A task that was claimed did not come about after all. */
    release: (ref: TeamRef, agent: string): void => tellRun(ref, agent, "stopped"),
    cancelSignIn: (): void => signingIn?.abort(),
    /** Try now: the user asked, or the computer woke up. */
    refresh(): void {
      if (!token) return;
      todo.all = true;
      fails = 0;
      if (socket && !socket.connected) socket.connect();
      kick();
    },
    dispose(): void {
      era++;
      signingIn?.abort();
      if (timer) clearTimeout(timer);
      if (teller) clearTimeout(teller);
      flushSave();
      closeSocket();
    },
  };
}

export type TeamService = ReturnType<typeof createTeamService>;
