import type { IssueComment, IssueProject, IssueRelation, IssueState } from "../../src/shared/issues";
import { issueUid } from "../../src/shared/issues";
import { arr, part, plainWords, rec, str, time, type Adapter, type AdapterInput, type Found } from "./adapter";
import { IssueError } from "./http";

/** https://docs.github.com/en/rest/issues (version 2026-03-10). GitHub Enterprise Server has the same API below /api/v3. */
export const githubBase = (site: string): string => (site === "https://github.com" ? "https://api.github.com" : `${site}/api/v3`);
export const githubHeaders = (token: string, site: string): Record<string, string> => ({
  authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "Drift",
  // An older Enterprise Server refuses a version it does not know; without one it takes its own.
  ...(site === "https://github.com" ? { "x-github-api-version": "2026-03-10" } : {}),
});

const STATES: IssueState[] = [{ id: "open", name: "Open", group: "todo" }, { id: "closed", name: "Closed", group: "done" }];

export function github({ http, site, connection }: AdapterInput): Adapter {
  const split = (at: string): { repo: string; n: string } => {
    const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(at);
    if (!m || m[1]!.split("/").some((x) => /^\.+$/.test(x))) throw new IssueError("bad_request", at);
    return { repo: m[1]!, n: m[2]! };
  };
  const repoOf = (p: IssueProject): string => split(`${p.key}#1`).repo;
  const project = (repo: string, id = ""): IssueProject => ({ id: id || repo, key: repo, name: repo, url: `${site}/${repo}` });
  const issue = (o: Record<string, unknown>): Found => {
    const repo = str(o.repository_url).split("/repos/")[1] ?? str(rec(o.repository).full_name);
    const closed = o.state === "closed";
    const people = arr(o.assignees).map((p) => ({ id: str(p.id), name: str(p.login) }));
    return {
      uid: issueUid("github", site, str(o.id)), service: "github", site, id: str(o.id), at: `${repo}#${str(o.number)}`, key: `${repo}#${str(o.number)}`,
      title: str(o.title), url: str(o.html_url), state: STATES[closed ? 1 : 0]!, priority: "", due: "",
      labels: (Array.isArray(o.labels) ? o.labels : []).map((l) => (typeof l === "string" ? l : str(rec(l).name))).filter(Boolean),
      people, mine: people.some((p) => p.id === connection.account.id), project: project(repo, str(rec(o.repository).id)), updatedAt: time(o.updated_at),
    };
  };
  // Pull requests are issues to this API.
  const issues = (v: unknown): Found[] => arr(v).filter((o) => !("pull_request" in o)).map(issue);
  const comment = (o: Record<string, unknown>): IssueComment => ({ id: str(o.id), author: str(rec(o.user).login), mine: str(rec(o.user).id) === connection.account.id, text: str(o.body), at: time(o.created_at) });

  const one = async (at: string): Promise<Record<string, unknown>> => {
    const { repo, n } = split(at);
    return http.get(`/repos/${repo}/issues/${n}`);
  };
  /** The newest hundred, the oldest of them first. */
  async function talk(at: string, count: number): Promise<{ list: IssueComment[]; more: boolean }> {
    const { repo, n } = split(at);
    const pages = Math.max(1, Math.ceil(count / 100));
    const last = arr(await http.get(`/repos/${repo}/issues/${n}/comments`, { per_page: 100, page: pages }));
    // The last page may hold only one or two of them.
    const before = pages > 1 && last.length < 50 ? arr(await http.get(`/repos/${repo}/issues/${n}/comments`, { per_page: 100, page: pages - 1 })) : [];
    const list = [...before, ...last].map(comment);
    return { list, more: count > list.length };
  }

  return {
    async me() {
      const r = await http.ask<Record<string, unknown>>("GET", "/user");
      const scopes = r.headers.get("x-oauth-scopes");
      const until = Date.parse(r.headers.get("github-authentication-token-expiration")?.replace(" UTC", "Z").replace(" ", "T") ?? "");
      return {
        account: { id: str(r.data.id), name: str(r.data.login) },
        // Tokens with chosen permissions do not say which they have.
        ...(scopes ? { mayWrite: /\b(repo|public_repo)\b/.test(scopes) } : {}),
        ...(until ? { expiresAt: until } : {}),
      };
    },
    async projects(text) {
      const out: IssueProject[] = [];
      const words = text.trim().toLowerCase();
      for (let page = 1; page <= 3; page++) {
        const list = arr(await http.get("/user/repos", { per_page: 100, page, sort: "pushed" }));
        out.push(...list.filter((r) => r.has_issues !== false && r.archived !== true).map((r) => project(str(r.full_name), str(r.id))));
        if (list.length < 100) break;
      }
      const found = out.filter((p) => p.key.toLowerCase().includes(words));
      // One the user can read without belonging to it.
      if (!found.length && /^[\w.-]+\/[\w.-]+$/.test(words)) {
        const r = await part("repo", [], null, () => http.get<Record<string, unknown>>(`/repos/${split(`${words}#1`).repo}`));
        if (r) found.push(project(str(r.full_name), str(r.id)));
      }
      return found;
    },
    async list(q) {
      const page = Number(q.cursor ?? 1) || 1;
      const state = q.open ? "open" : "closed";
      if (q.text) {
        const words = (q.project ? plainWords(q.text) : q.text.replace(/["\\]/g, " ").trim()).slice(0, 150);
        const where = q.project ? `repo:${repoOf(q.project)}` : `assignee:${connection.account.name}`;
        const r = await http.get<Record<string, unknown>>("/search/issues", { q: `${words} is:issue state:${state} ${where}`, sort: "updated", per_page: 50, page });
        return { issues: issues(r.items), ...(arr(r.items).length === 50 ? { next: String(page + 1) } : {}) };
      }
      const raw = arr(await http.get(q.project ? `/repos/${repoOf(q.project)}/issues` : "/issues", { ...(q.project ? {} : { filter: "assigned" }), state, sort: "updated", per_page: 100, page }));
      return { issues: issues(raw), ...(raw.length === 100 ? { next: String(page + 1) } : {}) };
    },
    head: async (at) => issue(await one(at)),
    async detail(at) {
      const { repo, n } = split(at);
      const o = await one(at);
      const missing: string[] = [];
      const said = Number(o.comments ?? 0) ? await part("comments", missing, { list: [], more: false }, () => talk(at, Number(o.comments))) : { list: [], more: false };
      const rel = (kind: IssueRelation["kind"]) => (x: Record<string, unknown>): IssueRelation => { const i = issue(x); return { kind, key: i.key, title: i.title, url: i.url, done: i.state.group === "done" }; };
      const deps = rec(o.issue_dependencies_summary);
      // Asked for only when the issue says that there are some.
      const subs = Number(rec(o.sub_issues_summary).total ?? 0) ? await part("subs", missing, [], async () => arr(await http.get(`/repos/${repo}/issues/${n}/sub_issues`, { per_page: 50 })).map(rel("sub"))) : [];
      const blocked = Number(deps.total_blocked_by ?? deps.blocked_by ?? 0) ? await part("blocks", missing, [], async () => arr(await http.get(`/repos/${repo}/issues/${n}/dependencies/blocked_by`, { per_page: 50 })).map(rel("blocked_by"))) : [];
      const parent = o.parent_issue_url ? await part("parent", missing, [], async () => [rel("parent")(await http.get(`/repos/${repo}/issues/${n}/parent`))]) : [];
      return { ...issue(o), body: str(o.body), comments: said.list, moreComments: said.more, relations: [...parent, ...subs, ...blocked], files: [], missing };
    },
    states: async () => STATES,
    async setState(at, state) {
      const { repo, n } = split(at);
      if (!STATES.some((s) => s.id === state)) throw new IssueError("bad_request");
      await http.ask("PATCH", `/repos/${repo}/issues/${n}`, { body: { state, ...(state === "closed" ? { state_reason: "completed" } : { state_reason: "reopened" }) } });
    },
    async comment(at, text) {
      const { repo, n } = split(at);
      await http.ask("POST", `/repos/${repo}/issues/${n}/comments`, { body: { body: text } });
    },
    async comments(at) {
      return (await talk(at, Number((await one(at)).comments ?? 0))).list;
    },
    file: async () => { throw new IssueError("not_found"); },
  };
}
