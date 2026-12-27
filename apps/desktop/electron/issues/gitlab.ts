import type { IssueComment, IssueFile, IssueRelation, IssueState } from "../../src/shared/issues";
import { issueUid } from "../../src/shared/issues";
import { arr, part, rec, str, time, type Adapter, type AdapterInput, type Found } from "./adapter";
import { IssueError } from "./http";

/** https://docs.gitlab.com/api/issues/ — GitLab.com and servers of one's own have the same API. */
export const gitlabBase = (site: string): string => `${site}/api/v4`;
export const gitlabHeaders = (token: string): Record<string, string> => ({ "private-token": token });

const STATES: IssueState[] = [{ id: "opened", name: "Open", group: "todo" }, { id: "closed", name: "Closed", group: "done" }];
const UPLOAD = /\[([^\]]*)\]\(\/uploads\/([0-9a-f]{32})\/([^)\s]+)\)/g;

/** A line that begins with "/" is a command to GitLab, also in a comment sent through the API: `/close`, `/assign @me`. */
export const withoutCommands = (s: string): string => s.replace(/^([ \t]*)\/(?=\w)/gm, "$1\\/");

export function gitlab({ http, site, connection }: AdapterInput): Adapter {
  const split = (at: string): { p: string; n: string } => {
    const m = /^(\d+)#(\d+)$/.exec(at);
    if (!m) throw new IssueError("bad_request", at);
    return { p: m[1]!, n: m[2]! };
  };
  const at_ = (at: string): string => { const { p, n } = split(at); return `/projects/${p}/issues/${n}`; };
  const issue = (o: Record<string, unknown>): Found => {
    const full = str(rec(o.references).full);
    const path = full.replace(/#\d+$/, "");
    const people = arr(o.assignees).map((p) => ({ id: str(p.id), name: str(p.name) || str(p.username) }));
    return {
      uid: issueUid("gitlab", site, str(o.id)), service: "gitlab", site, id: str(o.id), at: `${str(o.project_id)}#${str(o.iid)}`, key: full || `#${str(o.iid)}`,
      title: str(o.title), url: str(o.web_url), state: STATES[o.state === "closed" ? 1 : 0]!, priority: "", due: str(o.due_date),
      labels: (Array.isArray(o.labels) ? o.labels : []).map((l) => (typeof l === "string" ? l : str(rec(l).name))).filter(Boolean),
      people, mine: people.some((p) => p.id === connection.account.id),
      project: { id: str(o.project_id), key: path, name: path.split("/").at(-1) ?? path, url: path ? `${site}/${path}` : "" }, updatedAt: time(o.updated_at),
    };
  };
  const comment = (o: Record<string, unknown>): IssueComment => ({ id: str(o.id), author: str(rec(o.author).name), mine: str(rec(o.author).id) === connection.account.id, text: str(o.body), at: time(o.created_at) });
  async function talk(at: string): Promise<{ list: IssueComment[]; more: boolean }> {
    const r = await http.ask<unknown>("GET", `${at_(at)}/notes`, { query: { per_page: 100, sort: "desc", order_by: "created_at", activity_filter: "only_comments" } });
    return { list: arr(r.data).filter((n) => n.system !== true).map(comment).reverse(), more: Boolean(r.headers.get("x-next-page")) };
  }
  const uploads = (text: string): IssueFile[] => [...text.matchAll(UPLOAD)].map((m) => ({ id: `${m[2]}/${m[3]}`, name: decodeURIComponent(m[3]!), size: 0, url: "" }));

  return {
    async me() {
      const u = await http.get<Record<string, unknown>>("/user");
      const t = await part("token", [], null, () => http.get<Record<string, unknown>>("/personal_access_tokens/self"));
      const scopes = t && Array.isArray(t.scopes) ? t.scopes.map(String) : null;
      // Good until the day begins, in the server's own time.
      const until = time(t?.expires_at);
      return { account: { id: str(u.id), name: str(u.name) || str(u.username) }, ...(scopes?.length ? { mayWrite: scopes.includes("api") } : {}), ...(until ? { expiresAt: until } : {}) };
    },
    async projects(text) {
      const list = arr(await http.get("/projects", { membership: true, with_issues_enabled: true, archived: false, simple: true, order_by: "last_activity_at", per_page: 100, search: text.trim() || undefined, search_namespaces: text.trim() ? true : undefined }));
      return list.map((p) => ({ id: str(p.id), key: str(p.path_with_namespace), name: str(p.name), url: str(p.web_url) }));
    },
    async list(q) {
      const id = q.project && /^\d+$/.test(q.project.id) ? q.project.id : "";
      if (q.project && !id) throw new IssueError("bad_request");
      const r = await http.ask<unknown>("GET", id ? `/projects/${id}/issues` : "/issues", { query: { ...(id ? {} : { scope: "assigned_to_me" }), state: q.open ? "opened" : "closed", order_by: "updated_at", sort: "desc", per_page: 100, page: q.cursor, search: q.text || undefined } });
      const next = r.headers.get("x-next-page");
      return { issues: arr(r.data).map(issue), ...(next ? { next } : {}) };
    },
    head: async (at) => issue(await http.get(at_(at))),
    async detail(at) {
      const o = await http.get<Record<string, unknown>>(at_(at));
      const missing: string[] = [];
      const said = await part("comments", missing, { list: [], more: false }, () => talk(at));
      const relations = await part<IssueRelation[]>("blocks", missing, [], async () => arr(await http.get(`${at_(at)}/links`)).map((x) => {
        const i = issue(x);
        // `blocks`: this one blocks that one.
        return { kind: x.link_type === "blocks" ? "blocks" : x.link_type === "is_blocked_by" ? "blocked_by" : "related", key: i.key, title: i.title, url: i.url, done: i.state.group === "done" };
      }));
      const files = uploads([str(o.description), ...said.list.map((c) => c.text)].join("\n"));
      return { ...issue(o), body: str(o.description), comments: said.list, moreComments: said.more, relations, files: files.filter((f, i) => files.findIndex((k) => k.id === f.id) === i), missing };
    },
    states: async () => STATES,
    async setState(at, state) {
      if (!STATES.some((s) => s.id === state)) throw new IssueError("bad_request");
      await http.ask("PUT", at_(at), { body: { state_event: state === "closed" ? "close" : "reopen" } });
    },
    async comment(at, text) {
      await http.ask("POST", `${at_(at)}/notes`, { body: { body: withoutCommands(text) } });
    },
    comments: async (at) => (await talk(at)).list,
    /** Since GitLab 17.4; an older server answers "not found". */
    file: (at, id, max) => {
      const m = /^([0-9a-f]{32})\/([^/\\]+)$/.exec(id);
      if (!m) throw new IssueError("not_found");
      return http.file(`/projects/${split(at).p}/uploads/${m[1]}/${encodeURIComponent(decodeURIComponent(m[2]!))}`, max);
    },
  };
}
