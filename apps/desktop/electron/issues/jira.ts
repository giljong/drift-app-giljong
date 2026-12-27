import type { IssueComment, IssueProject, IssueRelation, IssueState } from "../../src/shared/issues";
import { issueUid } from "../../src/shared/issues";
import { arr, part, rec, str, time, type Adapter, type AdapterInput, type Found } from "./adapter";
import { fromAdf, toAdf, toWiki } from "./jira-text";
import { IssueError } from "./http";

/**
 * Jira Cloud (REST v3, https://developer.atlassian.com/cloud/jira/platform/rest/v3) and Jira Data Center, a server of
 * the company's own (REST v2). They differ in how one signs in, how lists are paged and how text is written.
 */
export const jiraBase = (site: string, cloudId?: string): string => (cloudId ? `https://api.atlassian.com/ex/jira/${cloudId}` : site);
export const jiraHeaders = (token: string, email?: string): Record<string, string> => ({
  authorization: email ? `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}` : `Bearer ${token}`,
});
export const isJiraCloud = (site: string): boolean => /\.(atlassian\.net|jira\.com)$/i.test(new URL(site).hostname);

const FIELDS = "summary,status,priority,assignee,duedate,labels,project,updated";
const GROUP: Record<string, IssueState["group"]> = { new: "todo", undefined: "todo", indeterminate: "doing", done: "done" };

export function jira({ http, site, connection }: AdapterInput): Adapter {
  const own = connection.own === true;
  const api = own ? "/rest/api/2" : "/rest/api/3";
  const num = (v: string): string => { if (!/^\d+$/.test(v)) throw new IssueError("bad_request", v); return v; };
  const read = (v: unknown): string => (typeof v === "string" ? v : fromAdf(v));
  const idOf = (u: Record<string, unknown>): string => str(u.accountId) || str(u.key) || str(u.name);
  const state = (s: Record<string, unknown>): IssueState => ({ id: str(s.id), name: str(s.name), group: GROUP[str(rec(s.statusCategory).key)] ?? "todo" });
  const toProject = (p: Record<string, unknown>): IssueProject => ({ id: str(p.id), key: str(p.key), name: str(p.name), url: `${site}/browse/${str(p.key)}` });
  const issue = (o: Record<string, unknown>): Found => {
    const f = rec(o.fields);
    const who = rec(f.assignee);
    return {
      uid: issueUid("jira", site, str(o.id)), service: "jira", site, id: str(o.id), at: str(o.id), key: str(o.key), title: str(f.summary), url: `${site}/browse/${str(o.key)}`,
      state: state(rec(f.status)), priority: str(rec(f.priority).name), due: str(f.duedate), labels: Array.isArray(f.labels) ? f.labels.map(str).filter(Boolean) : [],
      people: idOf(who) ? [{ id: idOf(who), name: str(who.displayName) }] : [], mine: Boolean(idOf(who)) && idOf(who) === connection.account.id, project: toProject(rec(f.project)), updatedAt: time(f.updated),
    };
  };
  const comment = (c: Record<string, unknown>): IssueComment => ({ id: str(c.id), author: str(rec(c.author).displayName), mine: idOf(rec(c.author)) === connection.account.id, text: read(c.body), at: time(c.created) });
  async function talk(at: string): Promise<{ list: IssueComment[]; more: boolean }> {
    const r = await http.get<Record<string, unknown>>(`${api}/issue/${num(at)}/comment`, { maxResults: 100, orderBy: "-created" });
    const list = arr(r.comments).map(comment).sort((a, b) => a.at - b.at);
    return { list, more: Number(r.total ?? 0) > list.length };
  }
  /** In quotes, with what ends them taken out. */
  const words = (s: string): string => `"${s.replace(/["\\]/g, " ").replace(/[+\-&|!(){}[\]^~*?:/]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200)}"`;

  return {
    async me() {
      const u = await http.get<Record<string, unknown>>(`${api}/myself`);
      const may = await part("permissions", [], null, () => http.get<Record<string, unknown>>(`${api}/mypermissions`, own ? {} : { permissions: "ADD_COMMENTS" }));
      const add = rec(rec(may?.permissions)[own ? "COMMENT_ISSUE" : "ADD_COMMENTS"]);
      return { account: { id: idOf(u), name: str(u.displayName) }, ...(typeof add.havePermission === "boolean" ? { mayWrite: add.havePermission } : {}) };
    },
    async projects(text) {
      if (own) return arr(await http.get(`${api}/project`)).map(toProject).filter((p) => `${p.key} ${p.name}`.toLowerCase().includes(text.trim().toLowerCase()));
      const r = await http.get<Record<string, unknown>>(`${api}/project/search`, { maxResults: 100, orderBy: "key", query: text.trim() || undefined });
      return arr(r.values).map(toProject);
    },
    async list(q) {
      const key = /^[A-Z][A-Z0-9_]+-\d+$/i.test(q.text.trim()) ? q.text.trim().toUpperCase() : "";
      const jql = [
        q.project ? `project = ${num(q.project.id)}` : "assignee = currentUser()",
        `statusCategory ${q.open ? "!=" : "="} Done`,
        // A search for a number that does not exist is an error to Jira, so the text is looked through as well only without one.
        ...(key ? [`issuekey = "${key}"`] : words(q.text) !== '""' ? [`text ~ ${words(q.text)}`] : []),
      ].join(" AND ") + " ORDER BY updated DESC";
      try {
        if (own) {
          const startAt = Number(q.cursor ?? 0) || 0;
          const r = await http.get<Record<string, unknown>>(`${api}/search`, { jql, startAt, maxResults: 100, fields: FIELDS });
          const got = arr(r.issues);
          return { issues: got.map(issue), ...(startAt + got.length < Number(r.total ?? 0) && got.length ? { next: String(startAt + got.length) } : {}) };
        }
        const r = await http.get<Record<string, unknown>>(`${api}/search/jql`, { jql, maxResults: 100, fields: FIELDS, nextPageToken: q.cursor });
        return { issues: arr(r.issues).map(issue), ...(str(r.nextPageToken) ? { next: str(r.nextPageToken) } : {}) };
      } catch (err) {
        if (key && err instanceof IssueError && err.code === "bad_request") return { issues: [] };
        throw err;
      }
    },
    head: async (at) => issue(await http.get(`${api}/issue/${num(at)}`, { fields: FIELDS })),
    async detail(at) {
      const o = await http.get<Record<string, unknown>>(`${api}/issue/${num(at)}`, { fields: `${FIELDS},description,parent,subtasks,issuelinks,attachment` });
      const f = rec(o.fields);
      const missing: string[] = [];
      const said = await part("comments", missing, { list: [], more: false }, () => talk(at));
      const rel = (kind: IssueRelation["kind"], x: Record<string, unknown>): IssueRelation => ({ kind, key: str(x.key), title: str(rec(x.fields).summary), url: `${site}/browse/${str(x.key)}`, done: state(rec(rec(x.fields).status)).group === "done" });
      const links = arr(f.issuelinks).flatMap((l): IssueRelation[] => {
        const blocks = /block/i.test(str(rec(l.type).name));
        if (l.outwardIssue) return [rel(blocks ? "blocks" : "related", rec(l.outwardIssue))];
        return l.inwardIssue ? [rel(blocks ? "blocked_by" : "related", rec(l.inwardIssue))] : [];
      });
      return {
        ...issue(o), body: read(f.description), comments: said.list, moreComments: said.more,
        relations: [...(rec(f.parent).key ? [rel("parent", rec(f.parent))] : []), ...arr(f.subtasks).map((s) => rel("sub", s)), ...links],
        files: arr(f.attachment).map((a) => ({ id: str(a.id), name: str(a.filename), size: Number(a.size ?? 0), url: "" })), missing,
      };
    },
    async states(project) {
      const kinds = arr(await http.get(`${api}/project/${num(project.id)}/statuses`));
      const all = kinds.flatMap((k) => arr(k.statuses).map(state));
      return all.filter((s, i) => all.findIndex((x) => x.id === s.id) === i);
    },
    /** A workflow says which steps are open from here; there may be none that leads to the state. */
    async setState(at, to) {
      const r = await http.get<Record<string, unknown>>(`${api}/issue/${num(at)}/transitions`);
      const step = arr(r.transitions).find((t) => str(rec(t.to).id) === to);
      if (!step) throw new IssueError("denied", "transition");
      await http.ask("POST", `${api}/issue/${num(at)}/transitions`, { body: { transition: { id: str(step.id) } } });
    },
    async comment(at, text) {
      await http.ask("POST", `${api}/issue/${num(at)}/comment`, { body: { body: own ? toWiki(text) : toAdf(text) } });
    },
    comments: async (at) => (await talk(at)).list,
    async file(at, id, max) {
      // Only a file of this very issue, whatever id was named.
      const o = await http.get<Record<string, unknown>>(`${api}/issue/${num(at)}`, { fields: "attachment" });
      const a = arr(rec(o.fields).attachment).find((x) => str(x.id) === id);
      if (!a) throw new IssueError("not_found");
      if (!own) return http.file(`${api}/attachment/content/${num(id)}?redirect=false`, max);
      const u = new URL(str(a.content));
      const root = new URL(site);
      if (u.origin !== root.origin || !u.pathname.startsWith(root.pathname.replace(/\/$/, ""))) throw new IssueError("bad_address");
      return http.file(u.pathname.slice(root.pathname.replace(/\/$/, "").length) + u.search, max);
    },
  };
}
