import type { IssueComment, IssueProject, IssueRelation, IssueState } from "../../src/shared/issues";
import { issueUid } from "../../src/shared/issues";
import { arr, lacking, part, rec, rows, str, thing, time, type Adapter, type Found, type McpInput } from "./adapter";
import { IssueError } from "./http";

/** https://linear.app/docs/mcp — only these are ever called. */
export const LINEAR_TOOLS = { read: ["get_user", "get_workspace", "list_teams", "list_issues", "get_issue", "list_comments", "list_issue_statuses"], write: ["save_comment", "create_comment", "save_issue", "update_issue"] };

const groupOf = (type: string): IssueState["group"] => (/^(completed|canceled|cancelled|duplicate)$/i.test(type) ? "done" : /^started$/i.test(type) ? "doing" : "todo");

export function linear({ mcp, site, connection, granted, hint }: McpInput): Adapter {
  /** Teams stand for projects: every issue is in exactly one, and its states belong to it. */
  const teams = async (text = ""): Promise<IssueProject[]> => rows(await mcp.read("list_teams", { limit: 100, query: text }), "teams").map((t) => ({ id: str(t.id), key: str(t.key) || str(t.name), name: str(t.name), url: str(t.url) }));
  const nameOf = (v: unknown): string => str(v) || str(rec(v).name) || str(rec(v).displayName);
  const issue = (o: Record<string, unknown>): Found => {
    const key = str(o.identifier) || str(o.id);
    const url = str(o.url);
    const status = rec(o.status ?? o.state);
    const type = str(o.statusType) || str(status.type) || (o.completedAt || o.canceledAt ? "completed" : o.startedAt ? "started" : "");
    const name = nameOf(o.status ?? o.state);
    const who = nameOf(o.assignee);
    const whoId = str(o.assigneeId) || str(rec(o.assignee).id);
    // The number changes when an issue moves to another team; the lasting id is there on newer servers only.
    const id = str(o.uuid) || key;
    return {
      uid: issueUid("linear", site, id), service: "linear", site, id, at: key, key, title: str(o.title), url,
      state: { id: name, name, group: groupOf(type) }, priority: Number(rec(o.priority).value ?? o.priority ?? 0) ? (str(rec(o.priority).name) || str(o.priorityLabel)) : "", due: str(o.dueDate).slice(0, 10),
      labels: (Array.isArray(o.labels) ? o.labels : []).map(nameOf).filter(Boolean),
      people: who ? [{ id: whoId || who, name: who }] : [], mine: Boolean(whoId) && whoId === connection.account.id,
      project: { id: str(o.teamId) || str(rec(o.team).id), key: str(rec(o.team).key) || key.replace(/-\d+$/, ""), name: nameOf(o.team), url: "" }, updatedAt: time(o.updatedAt),
    };
  };
  const at = (v: string): string => { if (!/^[\w-]{2,60}$/.test(v)) throw new IssueError("bad_request", v); return v; };
  const one = async (v: string): Promise<Record<string, unknown>> => {
    const o = thing(await mcp.read("get_issue", { "id!": at(v), includeRelations: true }), "issue");
    if (!str(o.id) && !str(o.identifier)) throw new IssueError("gone");
    return o;
  };
  async function talk(v: string): Promise<{ list: IssueComment[]; more: boolean }> {
    const r = await mcp.read("list_comments", { "issueId!": at(v), limit: 100 });
    const list = rows(r, "comments").map((c): IssueComment => {
      const by = rec(c.author ?? c.user);
      return { id: str(c.id), author: nameOf(c.author ?? c.user), mine: str(by.id) === connection.account.id, text: str(c.body), at: time(c.createdAt) };
    }).sort((a, b) => a.at - b.at);
    return { list, more: rec(r).hasNextPage === true };
  }

  return {
    async me() {
      const u = thing(await mcp.read("get_user", { "query!": "me" }), "user");
      const w = await mcp.read("get_workspace").then((v) => thing(v, "workspace"), () => ({}) as Record<string, unknown>);
      const key = str(w.urlKey) || /^https:\/\/linear\.app\/([\w-]+)\//.exec(str(u.url))?.[1] || "";
      const lacks = await lacking(mcp, { comments: ["list_comments"], write: ["save_comment", "create_comment"], states: ["save_issue", "update_issue"] });
      const scope = granted();
      const space = key || str(w.id) ? { id: str(w.id) || key, name: str(w.name) || key } : hint?.spaceId ? { id: hint.spaceId, name: hint.spaceName ?? "" } : undefined;
      return { account: { id: str(u.id), name: str(u.name) || str(u.displayName) || str(u.email) }, ...(space ? { space } : {}), ...(key ? { site: `https://linear.app/${key}` } : {}), mayWrite: !lacks.includes("write") && (!scope || /\bwrite\b/.test(scope)), lacks };
    },
    projects: (text) => teams(text.trim()),
    async list(q) {
      const r = await mcp.read("list_issues", { ...(q.project ? { "team!": q.project.id || q.project.key } : { "assignee!": "me" }), query: q.text, cursor: q.cursor, limit: 100, orderBy: "updatedAt" });
      const next = rec(r).hasNextPage === true ? str(rec(r).cursor) || str(rec(r).nextCursor) : "";
      return { issues: rows(r, "issues").map(issue).map((x) => (q.project ? x : { ...x, mine: true })).filter((x) => x.id && (x.state.group === "done") !== q.open), ...(next ? { next } : {}) };
    },
    head: async (v) => issue(await one(v)),
    async detail(v) {
      const o = await one(v);
      const missing: string[] = [];
      const said = await part("comments", missing, { list: [], more: false }, () => talk(v));
      const r = rec(o.relations);
      const rel = (kind: IssueRelation["kind"], list: unknown): IssueRelation[] => arr(list).map((x) => {
        const k = str(x.identifier) || str(x.id);
        return { kind, key: k, title: str(x.title), url: str(x.url) || (/^[A-Z0-9]+-\d+$/.test(k) ? `${site}/issue/${k}` : ""), done: groupOf(str(x.statusType)) === "done" };
      });
      return { ...issue(o), body: str(o.description), comments: said.list, moreComments: said.more, relations: [...rel("blocked_by", r.blockedBy), ...rel("blocks", r.blocks), ...rel("related", r.relatedTo)], files: [], missing };
    },
    states: async (project) => rows(await mcp.read("list_issue_statuses", { "team!": project.id || project.key }), "statuses", "issueStatuses").map((s) => ({ id: str(s.name), name: str(s.name), group: groupOf(str(s.type)) })),
    async setState(v, state) {
      await mcp.write("save_issue|update_issue", { "id!": at(v), "state!": state });
    },
    async comment(v, text) {
      // A name after "@" would call somebody.
      await mcp.write("save_comment|create_comment", { "issueId!": at(v), "body!": text.replace(/@(?=\w)/g, "@\u200b") });
    },
    comments: async (v) => (await talk(v)).list,
    file: async () => { throw new IssueError("unsupported"); },
  };
}
