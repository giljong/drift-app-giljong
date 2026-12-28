/**
 * Work kept in other services, on this computer: who is signed in where, which project belongs to which folder, what
 * was read, and what goes back. Nothing here calls an AI, opens a port or needs a Drift server.
 *
 * - Reading never starts or changes anything. Writing needs a connection the user allowed to write and a text the
 *   user sent, or a rule the user switched on for that project.
 * - Tokens stay in the system's key store and in this process.
 * - A service that does not answer costs its own list and nothing else.
 */
import { createHash, randomUUID } from "node:crypto";
import { reviewEvidence } from "../../src/shared/review-evidence";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  asked, cleanSite, goalOf, hasTag, isJiraCloud, issueEntryId,matchesText, originFrom, passesByItself, readRef, refOf, reportText, requestText, settledWell, sortIssues, tagged, webUrl,
  ISSUE_SERVICES, isMcp, OWN_APP, quoted, samePerson, SERVICE_CAN, SERVICE_NAMES, SYNC_MODES, whoOf,
  type Issue, type IssueConnection, type IssueDetail, type IssueErrorCode, type IssueLink, type IssueList, type IssueProject, type IssuePush, type IssueQuery, type IssueRef, type IssueSent, type IssueService, type IssueState, type IssuesView, type McpService,
} from "../../src/shared/issues";
import type { RequestList } from "../../src/shared/task-origin";
import { isFinished, projectOf, type Task, type TaskOrigin } from "../../src/shared/task-core";
import type { SecretStore } from "../secret-store";
import type { TaskService, TaskView } from "../tasks/service";
import type { Adapter, Found, Page } from "./adapter";
import { asana, ASANA_TOOLS } from "./asana";
import { github, githubBase, githubHeaders } from "./github";
import { gitlab, gitlabBase, gitlabHeaders } from "./gitlab";
import { createHttp, IssueError, type Fetch, type Http } from "./http";
import { jira, jiraBase, jiraHeaders } from "./jira";
import { linear, LINEAR_TOOLS } from "./linear";
import { createMcp } from "./mcp";
import { notion, NOTION_TOOLS } from "./notion";
import { PLACES, renew as renewGrant, revoke, signIn, type Grant, type Hint } from "./oauth";
import { slack, SLACK_TOOLS } from "./slack";

export type Failed = { error: IssueErrorCode | string; detail?: string };
export type ConnectInput = { id?: string; service: IssueService; site: string; auth: "token" | "gh" | "oauth"; email?: string; token?: string; write: boolean; /** Of the app the user made at the service. */ clientId?: string; clientSecret?: string; dm?: boolean };
export type SendInput = { taskId: string; text: string; to?: string; /** State the user saw when deciding. */ from?: string };
type Tasks = Pick<TaskService["client"], "state" | "begin" | "setOrigin" | "setOriginAccount" | "markShared"> & Partial<Pick<TaskService["client"], "act">>;
type Completion = IssuePush & { reviewVersion?: string };

function completionVersion(t: TaskView): string | undefined {
  if (t.archived || !settledWell(t as Task) || !reviewEvidence(t as Task).eligible) return;
  return createHash("sha256").update(JSON.stringify([
    t.uid, t.report, t.qa.at(-1), t.doneCriteria, t.addenda, t.policy?.qa, t.mode,
  ])).digest("hex");
}

export type IssuesDeps = {
  dir: () => string;
  secrets: SecretStore;
  fetch: Fetch;
  tasks: Tasks;
  locale: () => "ko" | "en";
  /** Token of the GitHub CLI's own sign-in. Asked for each time and never written down. */
  ghToken: (host: string) => Promise<string | null>;
  hasGh: () => boolean;
  /** Shows the service's sign-in page in the user's browser. */
  open: (url: string) => void;
  version: string;
  changed: () => void;
  /** Issues of open tasks as they are now. */
  onRequests: (list: RequestList) => void;
  /** Something the user has to know without looking: a report that could not be sent. */
  notify?: (n: { taskId: string; key: string; error: IssueErrorCode }) => void;
  now?: () => number;
};

type Store = { connections: IssueConnection[]; links: IssueLink[]; pushes: IssuePush[]; sent: IssueSent[]; /** Task and what was already told about it by itself. */ told: Record<string, string>; /** Issue → when it last changed, as far as it was looked at. */ seen: Record<string, number>; since: number };

/** How often open work is compared with the service. One or two requests per connection. */
const POLL_MS = 5 * 60_000;
const LIST_MS = 60_000;
const MAX_FILE = 25 * 1024 * 1024;
const MAX_TRIES = 8;
const MCP = { asana: { make: asana, may: ASANA_TOOLS }, slack: { make: slack, may: SLACK_TOOLS }, linear: { make: linear, may: LINEAR_TOOLS }, notion: { make: notion, may: NOTION_TOOLS } };
/** Of any request to a service, for those that count them. */
type Line = { calls: () => number; again?: () => void };
const failure = (err: unknown): { error: IssueErrorCode; detail?: string } => (err instanceof IssueError ? { error: err.code, ...(err.message && err.message !== err.code ? { detail: err.message } : {}) } : { error: "server", detail: (err as Error)?.name });

export function createIssuesService(deps: IssuesDeps) {
  const now = deps.now ?? Date.now;
  const file = (): string => path.join(deps.dir(), "state.json");
  const store: Store = { connections: [], links: [], pushes: [], sent: [], told: {}, seen: {}, since: now() };
  try {
    Object.assign(store, JSON.parse(readFileSync(file(), "utf8")));
  } catch { /* first use */ }
  // Asana was reached with a personal token before. Its account, projects and rules stay; the user signs in once more.
  const old = store.connections.filter((c) => isMcp(c.service) && c.auth !== "oauth");
  store.connections = store.connections.map((c) => (old.includes(c) ? { ...c, auth: "oauth", state: "auth" } : c));
  const live = new Map<string, { http: Line; adapter: Adapter }>();
  const lists = new Map<string, { at: number; page: Page }>();
  const details = new Map<string, { at: number; value: IssueDetail }>();
  const states = new Map<string, { at: number; value: IssueState[] }>();
  let saver: NodeJS.Timeout | null = null;
  let timer: NodeJS.Timeout | null = null;
  let polling: Promise<void> | null = null;
  let sending: Promise<void> = Promise.resolve();
  let closed = false;

  // ── keeping ───────────────────────────────────────────────────────────

  function save(): void {
    if (saver) clearTimeout(saver);
    saver = null;
    mkdirSync(deps.dir(), { recursive: true });
    const tmp = `${file()}.tmp`;
    writeFileSync(tmp, JSON.stringify(store), { mode: 0o600 });
    renameSync(tmp, file());
  }
  function touch(): void {
    saver ??= setTimeout(save, 200);
    deps.changed();
  }
  const keyOf = (id: string): string => `issues-${id}`;
  const grantOf = (id: string): Grant | null => {
    try { return JSON.parse(deps.secrets.get(keyOf(id))) as Grant; } catch { return null; }
  };
  const connection = (id: string): IssueConnection => {
    const c = store.connections.find((x) => x.id === id);
    if (!c) throw new IssueError("not_connected");
    return c;
  };
  const patch = (id: string, p: Partial<IssueConnection>): void => {
    store.connections = store.connections.map((c) => (c.id === id ? { ...c, ...p } : c));
  };

  // ── one connection ────────────────────────────────────────────────────

  /** Through the service's MCP server. `keep` gets a token that was made anew, before it is used. */
  function openMcp(c: Pick<IssueConnection, "site" | "account" | "space" | "dm"> & { service: McpService }, grant: () => Promise<Grant | null>, keep: (g: Grant) => Promise<void>, hint?: Hint): { http: Line; adapter: Adapter } {
    let scope = "";
    const token = async (fresh: boolean): Promise<string> => {
      let g = await grant();
      if (!g) throw new IssueError("auth");
      // Requests go one after the other, so a refresh token is never used twice at once.
      if (fresh || (g.until && g.until - now() < 60_000)) await keep((g = await renewGrant(c.service, g, deps.fetch, now())));
      scope = g.scope ?? "";
      return g.access;
    };
    const mcp = createMcp(PLACES[c.service].url, token, MCP[c.service].may, { fetch: deps.fetch, version: deps.version, now });
    const http = createHttp(PLACES[c.service].url, () => ({}), { fetch: deps.fetch, now });
    return { http: { calls: () => mcp.calls() + http.calls(), again: mcp.again }, adapter: MCP[c.service].make({ mcp, site: c.site, connection: c, granted: () => scope, http, ...(hint ? { hint } : {}) }) };
  }
  function open(c: Pick<IssueConnection, "site" | "auth" | "email" | "own" | "cloudId" | "account"> & { service: Exclude<IssueService, McpService> }, token: () => Promise<string>): { http: Http; adapter: Adapter } {
    const make = { jira, github, gitlab }[c.service];
    const base = { jira: jiraBase(c.site, c.cloudId), github: githubBase(c.site), gitlab: gitlabBase(c.site) }[c.service];
    const headers = async (): Promise<Record<string, string>> => {
      const secret = await token();
      if (!secret) throw new IssueError(c.auth === "gh" ? "no_gh" : "auth");
      return c.service === "jira" ? jiraHeaders(secret, c.own ? undefined : c.email) : c.service === "github" ? githubHeaders(secret, c.site) : gitlabHeaders(secret);
    };
    const http = createHttp(base, headers, { fetch: deps.fetch, now });
    return { http, adapter: make({ http, site: c.site, connection: c }) };
  }
  function use(id: string): { http: Line; adapter: Adapter } {
    const c = connection(id);
    let x = live.get(id);
    if (!x) {
      const s = c.service;
      if (isMcp(s)) x = openMcp({ ...c, service: s }, async () => { await deps.secrets.ready(); return grantOf(id); }, async (g) => {
        // Disconnected meanwhile: nothing of it comes back.
        if (!store.connections.some((k) => k.id === id)) throw new IssueError("not_connected");
        if (!(await deps.secrets.set(keyOf(id), JSON.stringify(g)))) throw new IssueError("no_secret_store");
      });
      else x = open({ ...c, service: s }, c.auth === "gh" ? ghOf(c.site, c.account?.id ?? "") : async () => { await deps.secrets.ready(); return deps.secrets.get(keyOf(id)); });
      live.set(id, x);
    }
    return x;
  }
  function ghOf(site: string, expected?: string): () => Promise<string> {
    let kept: { at: number; token: string } | null = null;
    return async () => {
      if (!kept || now() - kept.at >= 10 * 60_000) {
        const token = await deps.ghToken(new URL(site).hostname);
        if (!token) throw new IssueError("no_gh");
        // connect() already calls me(). For existing links verify this exact token before caching it.
        if (expected !== undefined) {
          const probe = open({ site, service: "github", auth: "gh", account: { id: expected, name: "" } }, async () => token);
          if (!expected || (await probe.adapter.me()).account.id !== expected) throw new IssueError("auth");
        }
        kept = { at: now(), token };
      }
      return kept.token;
    };
  }
  /** Runs a call and remembers what it says about the connection as a whole. */
  async function on<T>(id: string, fn: (a: Adapter) => Promise<T>): Promise<T> {
    const c = connection(id);
    const { adapter } = use(id);
    try {
      const r = await fn(adapter);
      if (c.state !== "ok" && store.connections.some((x) => x.id === id)) { patch(id, { state: "ok", checkedAt: now() }); touch(); }
      return r;
    } catch (err) {
      const code = failure(err).error;
      if (["auth", "network", "tls", "limit", "no_gh", "server", "bad_address"].includes(code) && store.connections.some((x) => x.id === id && x.state !== code)) { patch(id, { state: code, checkedAt: now() }); touch(); }
      throw err;
    }
  }

  /** Signs in with a token and looks who that is. Nothing is kept unless it works. */
  async function connect(p: ConnectInput): Promise<{ ok: true; id: string } | Failed> {
    const service = ISSUE_SERVICES.find((s) => s === p?.service);
    if (!service) return { error: "bad_request" };
    const old = p.id ? store.connections.find((c) => c.id === p.id) : undefined;
    if (p.id && !old) return { error: "not_connected" };
    if (isMcp(service)) return connectMcp({ ...p, service: old && isMcp(old.service) ? old.service : service }, old);
    const site = old?.site ?? cleanSite(service, String(p.site ?? ""));
    if (!site) return { error: "bad_address" };
    const auth = service === "github" && p.auth === "gh" ? "gh" : "token";
    await deps.secrets.ready();
    if (auth === "token" && !(await deps.secrets.available())) return { error: "no_secret_store" };
    const given = String(p.token ?? "").trim();
    // A token goes into a header: a line end in it would begin another one.
    if (/[^\x21-\x7e]/.test(given)) return { error: "auth" };
    const token = given || (old ? deps.secrets.get(keyOf(old.id)) : "");
    if (auth === "token" && !token) return { error: "auth" };
    const own = service === "jira" && !isJiraCloud(site);
    const email = service === "jira" && !own ? String(p.email ?? old?.email ?? "").trim() : "";
    if (service === "jira" && !own && !/^[^\s:]+@[^\s:]+$/.test(email)) return { error: "bad_email" };
    const seed = { service, site, auth: auth as "token" | "gh", ...(email ? { email } : {}), ...(own ? { own } : {}), account: { id: "", name: "" } };
    const get = auth === "gh" ? ghOf(site) : async () => token;
    try {
      let cloudId = "";
      let me;
      try {
        me = await open(seed, get).adapter.me();
      } catch (err) {
        // Tokens with chosen permissions are refused at the site itself; Atlassian takes them at its gateway.
        if (service !== "jira" || own || !(err instanceof IssueError) || !["auth", "denied"].includes(err.code)) throw err;
        const t = await createHttp(site, () => ({}), { fetch: deps.fetch, now }).get<{ cloudId?: unknown }>("/_edge/tenant_info").catch(() => null);
        if (typeof t?.cloudId !== "string" || !/^[\w-]{10,64}$/.test(t.cloudId)) throw err;
        cloudId = t.cloudId;
        me = await open({ ...seed, cloudId }, get).adapter.me();
      }
      if (!me.account.id) return { error: "bad_address" };
      if (old && old.account.id !== me.account.id) return { error: "other_account", detail: me.account.name };
      const twin = store.connections.find((c) => c.id !== old?.id && c.service === service && c.site === site && c.account.id === me.account.id);
      if (twin) return { error: "twice" };
      const id = old?.id ?? randomUUID();
      if (auth === "token" && given && !(await deps.secrets.set(keyOf(id), given))) return { error: "no_secret_store" };
      if (auth === "gh" && old) await deps.secrets.set(keyOf(id), "");
      const c: IssueConnection = { id, ...seed, ...(cloudId ? { cloudId } : {}), account: me.account, write: p.write === true, ...(me.mayWrite === undefined ? {} : { mayWrite: me.mayWrite }), ...(me.expiresAt ? { expiresAt: me.expiresAt } : {}), state: "ok", checkedAt: now() };
      store.connections = old ? store.connections.map((x) => (x.id === id ? c : x)) : [...store.connections, c];
      forget(id);
      save();
      deps.changed();
      kick(old ? 0 : 1000);
      return { ok: true, id };
    } catch (err) {
      const f = failure(err);
      // Who one is, is always there: without it, this is another address.
      return f.error === "gone" ? { ...f, error: "bad_address" } : f;
    }
  }
  /** The user signing in to a service's MCP server, one at a time. */
  let signing: AbortController | null = null;
  async function connectMcp(p: ConnectInput & { service: McpService }, old?: IssueConnection): Promise<{ ok: true; id: string } | Failed> {
    await deps.secrets.ready();
    if (!(await deps.secrets.available())) return { error: "no_secret_store" };
    const app = OWN_APP[p.service];
    const clientId = app ? String(p.clientId ?? "").trim() || (old?.clientId ?? "") : "";
    const clientSecret = app ? String(p.clientSecret ?? "").trim() || (old && old.clientId === clientId ? (grantOf(old.id)?.clientSecret ?? "") : "") : "";
    if (app && (!/^[\w.-]{4,200}$/.test(clientId) || (app.secret && !clientSecret) || /[^\x21-\x7e]/.test(clientSecret))) return { error: "bad_client" };
    const dm = p.service === "slack" && p.dm === true;
    signing?.abort();
    const mine = (signing = new AbortController());
    let grant: Grant | null = null;
    const give = async (error: string, detail?: string): Promise<Failed> => { if (grant) await revoke(grant, deps.fetch); return { error, ...(detail ? { detail } : {}) }; };
    try {
      const got = await signIn({ service: p.service, ...(clientId ? { clientId } : {}), ...(clientSecret ? { clientSecret } : {}), write: p.write === true, dm }, { fetch: deps.fetch, open: deps.open, ko, now }, mine.signal);
      grant = got.grant;
      const seed = { service: p.service, site: old?.site ?? cleanSite(p.service, "")!, account: { id: "", name: "" }, ...(dm ? { dm } : {}) };
      const me = await openMcp(seed, async () => grant, async (g) => { grant = g; }, got.hint).adapter.me();
      const site = me.site ? cleanSite(p.service, me.site) : seed.site;
      if (!me.account.id || !site) return await give("bad_address");
      const c: IssueConnection = {
        id: old?.id ?? randomUUID(), service: p.service, site, auth: "oauth", ...(clientId ? { clientId } : {}), ...(me.space ? { space: me.space } : {}), ...(dm ? { dm } : {}), account: me.account,
        write: p.write === true, ...(me.mayWrite === undefined ? {} : { mayWrite: me.mayWrite }), ...(me.lacks?.length ? { lacks: me.lacks } : {}), state: "ok", checkedAt: now(),
      };
      // Another workspace is another account as well: its projects and issues are not these.
      if (old && (old.account.id !== c.account.id || (old.space && old.space.id !== c.space?.id))) return await give("other_account", [me.account.name, me.space?.name].filter(Boolean).join(" · "));
      if (store.connections.some((x) => x.id !== c.id && x.service === c.service && x.site === c.site && whoOf(x) === whoOf(c))) return await give("twice");
      if (mine.signal.aborted) return await give("cancelled");
      if (!(await deps.secrets.set(keyOf(c.id), JSON.stringify(grant)))) return await give("no_secret_store");
      store.connections = store.connections.some((x) => x.id === c.id) ? store.connections.map((x) => (x.id === c.id ? c : x)) : [...store.connections, c];
      forget(c.id);
      save();
      deps.changed();
      kick(old ? 0 : 1000);
      return { ok: true, id: c.id };
    } catch (err) {
      const f = failure(err);
      return await give(f.error, f.detail);
    } finally {
      if (signing === mine) signing = null;
    }
  }
  function cancelConnect(): { ok: true } {
    signing?.abort();
    return { ok: true };
  }
  /** What was read with a connection; its token and links stay. */
  function forget(id: string): void {
    live.delete(id);
    for (const m of [lists, details, states]) for (const k of [...m.keys()]) if (k.startsWith(`${id} `)) m.delete(k);
  }
  /** Takes the token and everything that was read with it off this computer. Tasks and their files stay. */
  async function disconnect(id: string): Promise<{ ok: true } | Failed> {
    const gone = store.connections.find((c) => c.id === id);
    if (!gone) return { error: "not_connected" };
    const mine = (r: IssueRef): boolean => connectionFor(r)?.id === id;
    store.pushes = store.pushes.filter((p) => !mine(p.ref));
    store.connections = store.connections.filter((c) => c.id !== id);
    store.links = store.links.filter((l) => l.connectionId !== id);
    forget(id);
    const g = isMcp(gone.service) ? grantOf(id) : null;
    rmSync(path.join(deps.dir(), "files", id), { recursive: true, force: true });
    await deps.secrets.set(keyOf(id), "");
    save();
    deps.changed();
    // Gone from here whether or not the service can be told.
    if (g) await revoke(g, deps.fetch);
    return { ok: true };
  }
  async function check(id: string): Promise<{ ok: true } | Failed> {
    try {
      // What the server offers may have changed: it is asked again.
      live.get(id)?.http.again?.();
      const me = await on(id, async (a) => {
        const result = await a.me();
        const saved = connection(id);
        if (saved.auth === "gh" && (!result.account.id || result.account.id !== saved.account.id)) throw new IssueError("auth");
        return result;
      });
      const { mayWrite: _m, expiresAt: _e, lacks: _l, ...c } = connection(id);
      store.connections = store.connections.map((x) => (x.id === id ? { ...c, account: me.account, state: "ok", checkedAt: now(), ...(me.mayWrite === undefined ? {} : { mayWrite: me.mayWrite }), ...(me.expiresAt ? { expiresAt: me.expiresAt } : {}), ...(me.lacks?.length ? { lacks: me.lacks } : {}) } : x));
      touch();
      return { ok: true };
    } catch (err) {
      return failure(err);
    }
  }
  function setWrite(id: string, write: boolean): { ok: true } | Failed {
    if (!store.connections.some((c) => c.id === id)) return { error: "not_connected" };
    patch(id, { write });
    touch();
    return { ok: true };
  }

  // ── projects ──────────────────────────────────────────────────────────

  async function projects(id: string, text: string): Promise<{ ok: true; projects: IssueProject[] } | Failed> {
    try {
      return { ok: true, projects: (await on(id, (a) => a.projects(text))).slice(0, 200) };
    } catch (err) {
      return failure(err);
    }
  }
  async function statesOf(id: string, project: IssueProject): Promise<IssueState[]> {
    const key = `${id} ${project.id || project.key}`;
    const old = states.get(key);
    if (old && now() - old.at < 10 * 60_000) return old.value;
    const value = await on(id, (a) => a.states(project));
    states.set(key, { at: now(), value });
    return value;
  }
  function saveLink(raw: Partial<IssueLink> & { connectionId: string; project: IssueProject }): { ok: true; id: string } | Failed {
    const c = store.connections.find((x) => x.id === raw?.connectionId);
    const p = raw?.project;
    if (!c || !p?.id) return { error: "bad_request" };
    const old = store.links.find((l) => (raw.id ? l.id === raw.id : l.connectionId === c.id && l.project.id === String(p.id)));
    const sync = SYNC_MODES.find((m) => m === raw.sync) ?? old?.sync ?? "confirm";
    const l: IssueLink = {
      id: old?.id ?? randomUUID(), connectionId: c.id,
      project: { id: String(p.id), key: String(p.key ?? ""), name: String(p.name ?? ""), url: webUrl(p.url) },
      dir: typeof raw.dir === "string" ? raw.dir : (old?.dir ?? ""), sync,
      auto: { comment: raw.auto?.comment ?? old?.auto.comment ?? false, states: raw.auto?.states ?? old?.auto.states ?? false },
      states: { ...(raw.states ?? old?.states ?? {}) },
      ...((raw.ai ?? old?.ai) === true ? { ai: true } : {}),
    };
    // Rules begin with what happens from now on, not with what lies there from before.
    if (sync === "auto" && old?.sync !== "auto") for (const t of roots()) if (t.origin?.ext && isFinished(t.status)) store.told[`${t.uid ?? t.id}:done`] = String(t.report?.at ?? 0);
    store.links = old ? store.links.map((x) => (x.id === old.id ? l : x)) : [...store.links, l];
    touch();
    return { ok: true, id: l.id };
  }
  function removeLink(id: string): { ok: true } {
    store.links = store.links.filter((l) => l.id !== id);
    touch();
    return { ok: true };
  }

  const roots = (): TaskView[] => deps.tasks.state().tasks.filter((t) => t.id === t.rootId);
  const sameSite = (c: IssueConnection, r: Pick<IssueRef, "service" | "site">): boolean => c.service === r.service && c.site.toLowerCase() === r.site.toLowerCase();
  const joins = (l: IssueLink, p: IssueProject): boolean => l.project.id === p.id || (l.project.key !== "" && l.project.key === p.key);
  /** How its project was joined here: by the account that reads the issue, else by another one for the same server. */
  const linkOf = (r: IssueRef): IssueLink | undefined => {
    const all = store.links.filter((l) => { const c = store.connections.find((x) => x.id === l.connectionId); return c && sameSite(c, r) && joins(l, r.project); });
    const id = connectionFor(r)?.id;
    return all.find((l) => l.connectionId === id) ?? all[0];
  };
  /**
   * Whose sign-in reads and writes an issue: the one that showed it, or the same person connected again. When that
   * is not known, the one its project was joined with, else one for the same server that works. `sure`: no guess
   * between several, as for everything that is written in somebody's name.
   */
  const connectionFor = (r: Pick<IssueRef, "service" | "site"> & Partial<IssueRef>, sure = false): IssueConnection | undefined => {
    const all = store.connections.filter((c) => sameSite(c, r));
    if (r.connectionId) return all.find((c) => c.id === r.connectionId) ?? (r.account ? all.find((c) => samePerson(c, r.account!)) : undefined);
    const own = all.filter((c) => r.project && store.links.some((l) => l.connectionId === c.id && joins(l, r.project!)));
    // To write in somebody's name it is not enough that nobody else is signed in just now.
    if (sure) return own.length === 1 ? own[0] : undefined;
    return own[0] ?? all.find((c) => c.state === "ok") ?? all[0];
  };
  const mustFor = (r: IssueRef, sure = false): IssueConnection => {
    const c = connectionFor(r, sure);
    if (!c) throw new IssueError(!store.connections.some((x) => sameSite(x, r)) ? "not_connected" : r.connectionId ? "account_gone" : "which_account");
    return c;
  };

  // ── reading ───────────────────────────────────────────────────────────

  async function page(c: IssueConnection, q: { project?: IssueProject; open: boolean; text: string; cursor?: string }, fresh: boolean): Promise<{ at: number; page: Page }> {
    const key = `${c.id} ${JSON.stringify([q.project?.id ?? "", q.open, q.text, q.cursor ?? ""])}`;
    const old = lists.get(key);
    if (old && !fresh && now() - old.at < LIST_MS) return old;
    const got = { at: now(), page: await on(c.id, (a) => a.list(q)) };
    lists.delete(key);
    lists.set(key, got);
    if (lists.size > 80) lists.delete(lists.keys().next().value!);
    return got;
  }

  async function list(q: IssueQuery): Promise<IssueList> {
    const text = String(q?.text ?? "").trim().slice(0, 200);
    const isOpen = q?.open !== false;
    type Source = { key: string; c: IssueConnection; project?: IssueProject };
    const problems: IssueList["problems"] = [];
    const sources: Source[] = [];
    if (q.projects) {
      for (const p of q.projects.slice(0, 20)) {
        const c = connectionFor(p);
        if (c) sources.push({ key: `${c.id}:${p.project.id}`, c, project: p.project });
        else problems.push({ service: p.service, site: p.site, error: "not_connected" });
      }
    } else if (q.scope === "project") {
      for (const l of store.links) if (l.dir === q.dir) { const c = store.connections.find((x) => x.id === l.connectionId); if (c) sources.push({ key: `${c.id}:${l.project.id}`, c, project: l.project }); }
    } else for (const c of store.connections) sources.push({ key: c.id, c });

    const next: Record<string, string> = {};
    let at = now();
    const got = await Promise.all(sources.filter((s) => !q.cursor || q.cursor[s.key]).map(async (s): Promise<Issue[]> => {
      const ask = { ...(s.project ? { project: s.project } : {}), open: isOpen, text, ...(q.cursor?.[s.key] ? { cursor: q.cursor[s.key]! } : {}) };
      const take = (r: { at: number; page: Page }): Issue[] => {
        if (r.page.next) next[s.key] = r.page.next;
        at = Math.min(at, r.at);
        return r.page.issues.map((x) => ({ ...x, connectionId: s.c.id, account: whoOf(s.c) }));
      };
      try {
        return take(await page(s.c, ask, q.fresh === true));
      } catch (err) {
        problems.push({ connectionId: s.c.id, service: s.c.service, site: s.c.site, ...failure(err) });
        // What was there a while ago is better than nothing, and says how old it is.
        const old = lists.get(`${s.c.id} ${JSON.stringify([s.project?.id ?? "", isOpen, text, ask.cursor ?? ""])}`);
        return old ? take(old) : [];
      }
    }));
    const seen = new Set<string>();
    // Seen with several accounts: the one its project was joined with goes first, as the user chose it for that.
    const joined = (x: Issue): boolean => store.links.some((l) => l.connectionId === x.connectionId && joins(l, x.project));
    const all = got.flat();
    return { issues: sortIssues([...all.filter(joined), ...all.filter((x) => !joined(x))].filter((x) => !seen.has(x.uid) && seen.add(x.uid))), next, problems, at };
  }

  async function detail(ref: IssueRef, fresh = false): Promise<IssueDetail> {
    const c = mustFor(ref);
    const key = `${c.id} ${ref.uid}`;
    const old = details.get(key);
    if (old && !fresh && now() - old.at < LIST_MS) return old.value;
    const d = { ...(await on(c.id, (a) => a.detail(ref.at))), connectionId: c.id, account: whoOf(c) };
    // An address can be given to another issue; the number tells.
    if (d.uid !== ref.uid) throw new IssueError("gone");
    details.delete(key);
    details.set(key, { at: now(), value: d });
    if (details.size > 60) details.delete(details.keys().next().value!);
    return d;
  }

  const ko = (): boolean => deps.locale() === "ko";
  const readable = (raw: unknown): IssueRef => {
    const r = readRef(raw, true);
    if (!r) throw new IssueError("bad_request");
    return r;
  };

  /** Everything the window shows of one issue, and what can be done with it. */
  async function look(raw: unknown, fresh = false): Promise<{ ok: true; issue: IssueDetail; task: { id: string } | null; link: IssueLink | null; write: boolean } | Failed> {
    try {
      const d = await detail(readable(raw), fresh);
      const c = connection(d.connectionId);
      const link = linkOf(d) ?? null;
      return { ok: true, issue: d, task: taskOf(d.uid) ?? null, link, write: mayWrite(c, link) };
    } catch (err) {
      return failure(err);
    }
  }
  /** Whose account a piece of work belongs to, said by the user where nothing tells. */
  function setAccount(taskId: string, connectionId: string): { ok: true } | Failed {
    const t = roots().find((x) => x.id === taskId);
    const ref = t?.origin?.ext;
    const c = store.connections.find((x) => x.id === connectionId);
    if (!t || !ref || !c || !sameSite(c, ref)) return { error: "not_found" };
    if (ref.connectionId && connectionFor(ref)) return { error: "bad_request" };
    const r = deps.tasks.setOriginAccount(taskId, { connectionId: c.id, account: whoOf(c) });
    touch();
    return r;
  }
  const mayWrite = (c: IssueConnection, l: IssueLink | null | undefined): boolean => c.write && c.mayWrite !== false && l?.sync !== "read";
  const taskOf = (uid: string): { id: string } | undefined => {
    const t = roots().find((x) => x.origin?.ext?.uid === uid && x.status !== "cancelled" && !x.archived);
    return t && { id: t.id };
  };

  // ── taking work over ──────────────────────────────────────────────────

  type Take = { ref: unknown; comments?: boolean; files?: string[] };
  /** What a new task is filled with. Reads, and copies the files that were chosen; starts nothing. */
  async function prepare(p: Take): Promise<{ ok: true; goal: string; origin: TaskOrigin; dir: string; files: Array<{ name: string; path: string }>; lost: string[] } | (Failed & { task?: string })> {
    try {
      const ref = readable(p?.ref);
      const there = taskOf(ref.uid);
      if (there) return { error: "linked", task: there.id };
      const d = await detail(ref, true);
      const o = { comments: p.comments !== false, ko: ko() };
      const files: Array<{ name: string; path: string }> = [];
      const lost: string[] = [];
      for (const id of (p.files ?? []).slice(0, 10)) {
        const f = d.files.find((x) => x.id === id);
        if (!f) continue;
        try {
          const data = await on(d.connectionId, (a) => a.file(ref.at, f.id, MAX_FILE));
          const dir = path.join(deps.dir(), "files", d.connectionId, randomUUID());
          mkdirSync(dir, { recursive: true });
          const name = path.basename(f.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")).replace(/^\.+/, "").slice(-150) || "file";
          writeFileSync(path.join(dir, name), data, { mode: 0o600 });
          files.push({ name, path: path.join(dir, name) });
        } catch {
          lost.push(f.name);
        }
      }
      const dir = linkOf(d)?.dir ?? "";
      return { ok: true, goal: goalOf(d, o), origin: originFrom(d, o), dir: dir && existsSync(dir) ? dir : "", files, lost };
    } catch (err) {
      return failure(err);
    }
  }
  /** `start` false: a task that waits until the user starts it. */
  /** `extra`: files the user added to those of the issue. */
  async function take(p: Take & { dir?: string; start: boolean; more?: Partial<Parameters<Tasks["begin"]>[0]>; note?: string; extra?: Array<{ name: string; path: string }> }): Promise<{ ok: true; id: string; lost: string[] } | (Failed & { task?: string })> {
    const r = await prepare(p);
    if ("error" in r) return r;
    const cwd = p.dir ?? r.dir;
    const goal = p.note?.trim() ? `${r.goal}\n\n${p.note.trim()}` : r.goal;
    const made = await deps.tasks.begin({ ...p.more, goal, ...(cwd ? { cwd } : {}), origin: r.origin, ...(p.start ? {} : { hold: true }) }, [...r.files, ...(p.extra ?? [])].map((f) => ({ path: f.path, name: f.name })), false);
    for (const f of r.files) rmSync(path.dirname(f.path), { recursive: true, force: true });
    if ("error" in made) return made.error.startsWith("linked:") ? { error: "linked", task: made.error.slice(7) } : made;
    store.seen[r.origin.ext!.uid] = now();
    return { ok: true, id: made.id, lost: r.lost };
  }
  async function join(taskId: string, raw: unknown): Promise<{ ok: true } | Failed> {
    try {
      const d = await detail(readable(raw), true);
      return deps.tasks.setOrigin(taskId, originFrom(d, { comments: true, ko: ko() }));
    } catch (err) {
      return failure(err);
    }
  }
  function part(taskId: string): { ok: true } | Failed {
    store.pushes = store.pushes.filter((p) => p.taskId !== taskId);
    const r = deps.tasks.setOrigin(taskId, null);
    touch();
    return r;
  }

  /**
   * What an AI at work may look up: only in projects linked with its folder that the user opened for this, only by
   * reading, and only through here, so that it never sees a sign-in. What comes back is marked as written by others.
   */
  const lent = new Map<string, { ref: IssueRef; link: string; project: string }>();
  /** Whether it is in the project the user opened. Not by name: two can have the same. What does not say so is not. */
  const within = (l: IssueLink, x: Pick<Issue, "service" | "project" | "projectIds">): boolean => {
    const same = (a: string, b: string): boolean => a !== "" && a.toLowerCase() === b.toLowerCase();
    switch (x.service) {
      case "github": return same(l.project.key, x.project.key);
      case "asana": return (x.projectIds ?? []).includes(l.project.id);
      case "linear": return x.project.id ? x.project.id === l.project.id : same(l.project.key, x.project.key);
      // Its answers do not say what a page belongs to; the search itself is refused where it cannot be kept inside.
      case "notion": return true;
      default: return same(l.project.id, x.project.id);
    }
  };
  const openLinks = (taskId: string): IssueLink[] => {
    const t = deps.tasks.state().tasks.find((x) => x.id === taskId);
    const root = t && roots().find((x) => x.id === t.rootId);
    const dir = root && projectOf(root as Task);
    return dir ? store.links.filter((l) => l.ai === true && l.dir === dir && store.connections.some((c) => c.id === l.connectionId)) : [];
  };
  async function lookUp(taskId: string, what: { text?: string; id?: string }): Promise<{ text: string } | Failed> {
    const t = deps.tasks.state().tasks.find((x) => x.id === taskId);
    const root = t && roots().find((x) => x.id === t.rootId);
    const open = openLinks(taskId);
    if (!open.length) return { error: "not_allowed" };
    try {
      if (what.id) {
        const it = lent.get(`${root!.id} ${what.id}`);
        const l = it && open.find((x) => x.id === it.link && x.project.id === it.project);
        if (!it || !l) return { error: "not_found" };
        const found = await detail(it.ref);
        // It may have been moved since, and the service follows it there.
        if (!within(l, found)) return { error: "not_found" };
        // What it is related to can be in a project that was not opened.
        const d = { ...found, relations: found.relations.map((r) => ({ ...r, title: "" })) };
        return { text: quoted(d, requestText(d, { comments: true, ko: ko() }).slice(0, 40_000), ko()) };
      }
      const words = String(what.text ?? "").trim().slice(0, 200);
      const lines: string[] = [];
      let wrong: unknown;
      for (const l of open) {
        const c = connection(l.connectionId);
        // One project that cannot be searched does not hide the others.
        const all = await page(c, { project: l.project, open: true, text: words }, false).then((r) => r.page.issues, (err: unknown) => { wrong ??= err; return []; });
        const got = all.filter((x) => within(l, x)).slice(0, 20);
        for (const x of got) {
          lent.set(`${root!.id} ${x.uid}`, { ref: refOf({ ...x, connectionId: c.id, account: whoOf(c) }), link: l.id, project: l.project.id });
          lines.push(`- id: ${x.uid}\n  ${[SERVICE_NAMES[x.service], x.key, x.state.name, x.from].filter(Boolean).join(" · ")}\n  ${x.title.replace(/\s+/g, " ").slice(0, 200)}`);
        }
      }
      while (lent.size > 1000) lent.delete(lent.keys().next().value!);
      if (!lines.length && wrong) throw wrong;
      if (wrong) lines.push("(One of the projects could not be searched.)");
      const first = connection(open[0]!.connectionId);
      return { text: lines.length ? quoted({ service: first.service, key: "", url: "" }, lines.join("\n"), ko()) : "Nothing found." };
    } catch (err) {
      return failure(err);
    }
  }

  // ── writing ───────────────────────────────────────────────────────────

  /** What the user is shown before anything goes out: the text, the states there are, and how the issue stands. */
  async function draft(taskId: string): Promise<{ ok: true; text: string; key: string; url: string; now: IssueState; states: IssueState[]; suggest: string; last: IssueSent | null; pending: IssuePush | null; max: number; service: IssueService } | (Failed & { /** For "which_account". */ accounts?: Array<{ id: string; name: string }> })> {
    try {
      const t = roots().find((x) => x.id === taskId);
      const ref = t?.origin?.ext;
      if (!t || !ref) throw new IssueError("not_found");
      const c = mustFor(ref, true);
      const l = linkOf(ref);
      if (!mayWrite(c, l)) throw new IssueError("read_only");
      const head = await on(c.id, (a) => a.head(ref.at));
      if (head.uid !== ref.uid) throw new IssueError("gone");
      const all = await statesOf(c.id, head.project).catch((): IssueState[] => []);
      const suggest = settledWell(t as Task) ? (l?.states.done ?? "") : !isFinished(t.status) ? (l?.states.working ?? "") : "";
      const max = SERVICE_CAN[ref.service].text ?? 30_000;
      return { ok: true, max, service: ref.service, text: reportText(t as Task, { ko: ko() }).slice(0, max), key: head.key || head.title.slice(0, 60), url: head.url, now: head.state, states: all, suggest: suggest === head.state.id ? "" : suggest, last: store.sent.filter((s) => s.taskId === taskId).at(-1) ?? null, pending: store.pushes.find((p) => p.taskId === taskId) ?? null };
    } catch (err) {
      const f = failure(err);
      const ref = roots().find((x) => x.id === taskId)?.origin?.ext;
      return f.error === "which_account" && ref ? { ...f, accounts: store.connections.filter((c) => sameSite(c, ref)).map((c) => ({ id: c.id, name: [c.account.name, c.space?.name].filter(Boolean).join(" · ") })) } : f;
    }
  }

  /** The user's own report. Answers when it is there, or says why it is not; then it waits to be sent again. */
  async function send(p: SendInput): Promise<{ ok: true; waiting: boolean } | Failed> {
    const t = roots().find((x) => x.id === p?.taskId);
    const ref = t?.origin?.ext;
    if (!t || !ref) return { error: "not_found" };
    const text = String(p.text ?? "").trim().slice(0, 30_000);
    if (!text && !p.to) return { error: "empty" };
    if (text.length > (SERVICE_CAN[ref.service].text ?? 30_000)) return { error: "too_long", detail: String(SERVICE_CAN[ref.service].text) };
    try {
      if (!mayWrite(mustFor(ref, true), linkOf(ref))) return { error: "read_only" };
    } catch (err) {
      return failure(err);
    }
    const push: IssuePush = { id: randomUUID(), taskId: t.id, ref: refOf(ref), text, ...(p.to ? { to: String(p.to) } : {}), ...(p.from ? { from: String(p.from) } : {}), at: now(), by: "user", tries: 0 };
    // A newer report takes the place of one that never got there.
    store.pushes = [...store.pushes.filter((x) => x.taskId !== t.id || x.said), push];
    save();
    await flush();
    const left = store.pushes.find((x) => x.id === push.id);
    if (!left) return { ok: true, waiting: false };
    if (left.error && passesByItself(left.error)) return { ok: true, waiting: true };
    // It was read by the user just now: what to do about it is theirs to say, and the text is still in the field.
    if (!left.said) store.pushes = store.pushes.filter((x) => x.id !== push.id);
    touch();
    return { error: left.error ?? "server", detail: left.error === "moved" ? left.now : left.detail };
  }
  /** `again` false: give it up. */
  async function settle(id: string, again: boolean): Promise<{ ok: true } | Failed> {
    const p = store.pushes.find((x) => x.id === id);
    if (!p) return { error: "not_found" };
    if (!again) store.pushes = store.pushes.filter((x) => x.id !== id);
    else store.pushes = store.pushes.map((x) => { if (x.id !== id) return x; const { error: _e, detail: _d, now: _n, from: _f, stopped: _s, ...rest } = x; return { ...rest, tries: Math.min(1, x.tries) }; });
    touch();
    if (again) await flush();
    return { ok: true };
  }

  /** One report at a time, whoever asked for it. */
  function flush(): Promise<void> {
    return (sending = sending.then(async () => {
      for (const p of [...store.pushes]) {
        if (closed || p.stopped || (p.error && !passesByItself(p.error)) || !store.pushes.includes(p)) continue;
        const left = await deliver(p);
        store.pushes = store.pushes.flatMap((x) => (x.id !== p.id ? [x] : left ? [left] : []));
        save();
        deps.changed();
      }
    }).catch((err: unknown) => console.warn("[issues] could not be sent", (err as Error)?.name)));
  }
  async function ensureCurrent(p: Completion): Promise<void> {
    if (p.by !== "auto" || p.begins) return;
    const detail = ko() ? "완료 결과를 다시 확인한 뒤 직접 반영해 주세요." : "Review the latest result before sending manually.";
    const check = await deps.tasks.act?.("check", p.taskId);
    const t = roots().find(x => x.id === p.taskId);
    const ref = t?.origin?.ext;
    const link = ref && linkOf(ref);
    if (!(check as { ok?: boolean })?.ok || closed || !store.pushes.some(x => x.id === p.id) ||
        !t || !ref || ref.uid !== p.ref.uid || !p.reviewVersion || completionVersion(t) !== p.reviewVersion ||
        link?.sync !== "auto" || link.connectionId !== connectionFor(ref, true)?.id ||
        link.connectionId !== mustFor(p.ref, true).id || (p.text && !link.auto.comment) ||
        (p.to && (!link.auto.states || link.states.done !== p.to))) throw new IssueError("moved", detail);
  }
  /** null: done. */
  async function deliver(p: IssuePush): Promise<IssuePush | null> {
    let x: IssuePush = { ...p, tries: p.tries + 1 };
    delete x.error;
    delete x.detail;
    delete x.now;
    try {
      await ensureCurrent(p);
      const c = mustFor(p.ref, true);
      // Asked again: the user may have taken the permission back while it waited.
      if (!mayWrite(c, linkOf(p.ref))) throw new IssueError("read_only");
      const at = p.ref.at;
      const head = await on(c.id, (a) => a.head(at));
      if (head.uid !== p.ref.uid) throw new IssueError("gone");
      // By itself, work only moves forward: what people finished or took up over there stays.
      const ahead = p.by === "auto" && (head.state.group === "done" || (p.begins && head.state.group === "doing"));
      const move = p.to && p.to !== head.state.id && !ahead ? p.to : "";
      // Somebody moved it since the user decided: what they did counts until the user has seen it.
      if (move && p.from && p.from !== head.state.id) return { ...x, error: "moved", now: head.state.name };
      if (p.text && !p.said) {
        // The last try may have got there without its answer coming back.
        const there = p.tries > 0 && (await on(c.id, (a) => a.comments(at))).some((k) => hasTag(k.text, p.id));
        // Kept before it is sent: Drift may end before the answer comes.
        store.pushes = store.pushes.map((k) => (k.id === p.id ? { ...k, tries: x.tries } : k));
        save();
        if (!there) {
          await ensureCurrent(p);
          await on(c.id, (a) => a.comment(at, tagged(p.text, p.id)));
        }
        x = { ...x, said: true };
        store.pushes = store.pushes.map((k) => (k.id === p.id ? { ...k, said: true } : k));
        save();
      }
      if (move) {
        await ensureCurrent(p);
        await on(c.id, (a) => a.setState(at, move, head.project));
      }
      const name = move ? ((await statesOf(c.id, head.project).catch((): IssueState[] => [])).find((s) => s.id === move)?.name ?? "") : "";
      store.sent = [...store.sent, { id: p.id, taskId: p.taskId, uid: p.ref.uid, at: now(), by: p.by, comment: Boolean(p.text), state: name }].slice(-300);
      deps.tasks.markShared(p.taskId, { at: now(), channel: p.ref.key, name: name });
      forgetIssue(c.id, p.ref.uid);
      return null;
    } catch (err) {
      const f = failure(err);
      const over = !passesByItself(f.error) || x.tries >= MAX_TRIES;
      if (over && p.by === "auto") deps.notify?.({ taskId: p.taskId, key: p.ref.key, error: f.error });
      return { ...x, ...f, ...(over ? { stopped: true } : {}) };
    }
  }
  function forgetIssue(id: string, uid: string): void {
    details.delete(`${id} ${uid}`);
    for (const k of [...lists.keys()]) if (k.startsWith(`${id} `)) lists.delete(k);
  }

  /** Own tasks changed. Only what the user switched on for the project goes out, each once. */
  function tasksChanged(): void {
    if (!store.links.some((l) => l.sync === "auto")) return;
    let news = false;
    for (const t of roots()) {
      const ref = t.origin?.ext;
      const l = ref && linkOf(ref);
      if (!ref || !l || l.sync !== "auto" || t.archived) continue;
      // The rule is for the account it was set for, and that must be the one it would be sent with.
      const c = connectionFor(ref, true);
      if (!c || c.id !== l.connectionId || !mayWrite(c, l)) continue;
      const key = t.uid ?? t.id;
      const queue = (what: string, mark: string, p: Partial<Completion>): void => {
        if (store.told[`${key}:${what}`] === mark) return;
        store.told[`${key}:${what}`] = mark;
        if (!p.text && !p.to) return;
        store.pushes = [...store.pushes, { id: randomUUID(), taskId: t.id, ref: refOf(ref), text: "", at: now(), by: "auto", tries: 0, ...p }];
        news = true;
      };
      if (["running", "delegated", "checking"].includes(t.status) && !isFinished(t.status) && t.startedAt) queue("working", "1", l.auto.states && l.states.working ? { to: l.states.working, begins: true } : {});
      if (store.told[`${key}:done`] === String(t.report?.at)) continue;
      const reviewVersion = completionVersion(t);
      if (reviewVersion) queue("done", String(t.report!.at), { reviewVersion, ...(l.auto.comment ? { text: reportText(t as Task, { brief: true, ko: ko() }).slice(0, SERVICE_CAN[ref.service].text ?? 30_000) } : {}), ...(l.auto.states && l.states.done ? { to: l.states.done } : {}) });
    }
    if (!news) return;
    touch();
    void flush();
  }

  // ── staying up to date ────────────────────────────────────────────────

  function kick(ms = POLL_MS): void {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void poll(), ms);
    timer.unref?.();
  }
  /** Compares the issues of open tasks with what the service has. Asks nothing when there are none. */
  function poll(): Promise<void> {
    return (polling ??= (async () => {
      try {
        await flush();
        const work = roots().filter((t) => t.origin?.kind === "ext" && t.origin.ext && !t.archived && !isFinished(t.status));
        for (const t of work) {
          const o = t.origin!;
          const ref = o.ext!;
          // Another account may not see it, which would look as if it were deleted.
          const c = connectionFor(ref, true);
          // Without a way in, there is no use in asking until the user has done something about it.
          if (!c || ["auth", "no_gh", "tls", "bad_address"].includes(c.state)) continue;
          try {
            const head: Found = await on(c.id, (a) => a.head(ref.at));
            if (head.uid !== ref.uid) continue;
            if (store.seen[ref.uid] === head.updatedAt) continue;
            const d = await detail(ref, true);
            store.seen[ref.uid] = head.updatedAt;
            const other = d.people.length > 0 && !d.mine ? d.people.map((p) => p.name).join(", ") : "";
            deps.onRequests({ requests: [{ id: issueEntryId(ref.uid), at: d.updatedAt, text: requestText(d, { comments: o.withComments === true, ko: ko() }), handled: other ? { by: other, at: d.updatedAt } : null }], channels: [], me: "", keepMs: Infinity });
          } catch (err) {
            const code = failure(err).error;
            // Also what one may no longer see answers "not there": the task says so and goes on.
            if (code === "gone") deps.onRequests({ requests: [], channels: [], me: "", keepMs: Infinity, gone: [issueEntryId(ref.uid)] });
            if (passesByItself(code)) continue;
          }
        }
        // Marks of issues nobody works on any more.
        const used = new Set(roots().flatMap((t) => (t.origin?.ext ? [t.origin.ext.uid] : [])));
        for (const uid of Object.keys(store.seen)) if (!used.has(uid)) delete store.seen[uid];
        saver ??= setTimeout(save, 200);
      } catch (err) {
        console.warn("[issues] could not be compared", (err as Error)?.name);
      } finally {
        polling = null;
        kick();
      }
    })());
  }

  const view = (): IssuesView => ({
    connections: store.connections, links: store.links, pushes: store.pushes, sent: store.sent.slice(-100),
    calls: Object.fromEntries(store.connections.map((c) => [c.id, live.get(c.id)?.http.calls() ?? 0])), gh: deps.hasGh(),
  });

  return {
    view, connect, cancelConnect, setAccount, lookUp, offers: (taskId: string): boolean => openLinks(taskId).length > 0, disconnect, check, setWrite, projects, saveLink, removeLink, list, look, prepare, take, join, part, draft, send, settle, tasksChanged, poll,
    states: async (id: string, project: IssueProject): Promise<{ ok: true; states: IssueState[] } | Failed> => {
      try { return { ok: true, states: await statesOf(id, project) }; } catch (err) { return failure(err); }
    },
    start: (): void => { for (const c of old) void deps.secrets.ready().then(() => deps.secrets.set(keyOf(c.id), "")).catch(() => undefined); if (old.length) save(); rmSync(path.join(deps.dir(), "files"), { recursive: true, force: true }); if (store.connections.length) kick(15_000); },
    /** The computer woke up or the network is back. */
    refresh: (): void => { if (store.connections.length) kick(2000); },
    dispose(): void {
      closed = true;
      signing?.abort();
      if (timer) clearTimeout(timer);
      if (saver) save();
    },
  };
}
export type IssuesService = ReturnType<typeof createIssuesService>;
export { asked, matchesText };
