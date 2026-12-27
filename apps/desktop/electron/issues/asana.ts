import type { IssueComment, IssueProject, IssueRelation, IssueState } from "../../src/shared/issues";
import { issueUid, matchesText } from "../../src/shared/issues";
import { isPrivateHost } from "../../src/shared/connections";
import { arr, lacking, part, rec, rows, str, thing, time, type Adapter, type Found, type McpInput } from "./adapter";
import { IssueError } from "./http";

/** https://developers.asana.com/docs/mcp-tools-reference — only these are ever called. */
export const ASANA_TOOLS = { read: ["get_me", "get_my_tasks", "get_tasks", "get_task", "get_task_stories", "get_projects", "get_project", "get_attachments", "search_tasks"], write: ["add_comment", "update_tasks"] };

const FIELDS = "name,completed,due_on,modified_at,permalink_url,assignee.name,tags.name,projects.name,projects.permalink_url,memberships.project.gid,memberships.section.name,memberships.section.gid";
const DONE = "done";
const OPEN = "open";

export function asana({ mcp, site, connection, http }: McpInput): Adapter {
  const gid = (v: string): string => { if (!/^\d+$/.test(v)) throw new IssueError("bad_request", v); return v; };
  const idOf = (o: Record<string, unknown>): string => str(o.gid) || str(o.id);
  const nextOf = (v: unknown): string => { const n = rec(v).next_page ?? rec(rec(v).data).next_page; return str(rec(n).offset) || str(n) || str(rec(v).next_offset); };
  const toProject = (p: Record<string, unknown>): IssueProject => ({ id: idOf(p), key: str(p.name), name: str(p.name), url: str(p.permalink_url) || (idOf(p) ? `${site}/0/${idOf(p)}` : "") });
  /** A task has no states of its own: it is done or not, and stands in a section of each of its projects. */
  const issue = (o: Record<string, unknown>, within = ""): Found => {
    const m = arr(o.memberships).find((x) => !within || idOf(rec(x.project)) === within);
    const section = rec(m?.section);
    const p = arr(o.projects).find((x) => !within || idOf(x) === within) ?? {};
    const who = rec(o.assignee);
    const id = idOf(o);
    const state: IssueState = o.completed ? { id: DONE, name: "Done", group: "done" } : idOf(section) ? { id: idOf(section), name: str(section.name), group: "todo" } : { id: OPEN, name: "Open", group: "todo" };
    return {
      uid: issueUid("asana", site, id), service: "asana", site, id, at: id, key: `#${id.slice(-6)}`, title: str(o.name), url: str(o.permalink_url) || `${site}/0/0/${id}`,
      state, priority: "", due: str(o.due_on), labels: arr(o.tags).map((t) => str(t.name)).filter(Boolean),
      people: idOf(who) ? [{ id: idOf(who), name: str(who.name) }] : [], mine: idOf(who) === connection.account.id, project: toProject(p), projectIds: [...arr(o.projects).map(idOf), ...arr(o.memberships).map((x) => idOf(rec(x.project)))].filter(Boolean), updatedAt: time(o.modified_at),
    };
  };
  const one = async (at: string, fields: string, more: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const o = thing(await mcp.read("get_task", { "task_id|task_gid!": gid(at), opt_fields: fields, include_comments: false, include_subtasks: false, ...more }), "task");
    if (!idOf(o)) throw new IssueError("gone");
    return o;
  };

  async function talk(at: string): Promise<{ list: IssueComment[]; more: boolean }> {
    const v = await mcp.read("get_task_stories", { "task_id|task_gid!": gid(at), resource_subtype: "comment_added", sort_ascending: false, limit: 100, opt_fields: "text,created_at,created_by.name,type,resource_subtype" });
    const said = rows(v, "stories").filter((s) => str(s.type) === "comment" || str(s.resource_subtype) === "comment_added" || (!s.type && !s.resource_subtype))
      .map((s): IssueComment => ({ id: idOf(s), author: str(rec(s.created_by).name), mine: idOf(rec(s.created_by)) === connection.account.id, text: str(s.text), at: time(s.created_at) })).sort((a, b) => a.at - b.at);
    return { list: said, more: Boolean(nextOf(v)) };
  }
  /** Whether a task can be put into a section, and with which words: the server's own description of the tool says so. */
  async function intoSection(): Promise<{ project: string; section: string } | null> {
    const t = await mcp.schema("update_tasks");
    const item = rec(rec(rec(t?.inputSchema?.properties).tasks).items);
    const names = Object.keys(rec(rec(rec(rec(item.properties).add_projects).items).properties));
    const section = names.find((x) => /section/i.test(x));
    const project = names.find((x) => /project/i.test(x));
    return section && project ? { project, section } : null;
  }
  async function update(at: string, change: Record<string, unknown>): Promise<void> {
    const r = await mcp.write("update_tasks", { "tasks!": [{ task: gid(at), ...change }] });
    // It answers "fine" and lists what was not done.
    const failed = rows(rec(r).failed ?? rec(rec(r).data).failed);
    if (failed.length) throw new IssueError("bad_request", JSON.stringify(failed[0]?.errors ?? failed[0]).slice(0, 200));
  }

  return {
    async me() {
      const u = thing(await mcp.read("get_me"), "user");
      const spaces = arr(u.workspaces).map((w) => ({ id: idOf(w), name: str(w.name) }));
      const now = thing(rec(u).workspace);
      const space = idOf(now) ? { id: idOf(now), name: str(now.name) } : spaces.length === 1 ? spaces[0] : undefined;
      const lacks = await lacking(mcp, { comments: ["get_task_stories"], files: ["get_attachments"], write: ["add_comment"], states: ["update_tasks"] });
      return { account: { id: idOf(u), name: str(u.name) || str(u.email) }, ...(space ? { space } : {}), mayWrite: !lacks.includes("write"), lacks };
    },
    async projects(text) {
      const words = text.trim().toLowerCase();
      const out: IssueProject[] = [];
      let offset = "";
      for (let i = 0; i < 5; i++) {
        const v = await mcp.read("get_projects", { limit: 100, offset, opt_fields: "name,permalink_url,archived" });
        out.push(...rows(v, "projects").filter((p) => p.archived !== true).map(toProject));
        offset = nextOf(v);
        if (!offset) break;
      }
      return out.filter((p) => p.id && p.name.toLowerCase().includes(words));
    },
    async list(q) {
      const since = q.open ? { completed_since: "now" } : {};
      const fits = (x: Found): boolean => (x.state.group === "done") !== q.open && (!q.text || matchesText(x, q.text));
      const p = q.project ? gid(q.project.id) : "";
      const v = await mcp.read(p ? "get_tasks" : "get_my_tasks", { ...(p ? { "project!": p } : {}), ...since, limit: 100, offset: q.cursor, opt_fields: FIELDS });
      const next = nextOf(v);
      return { issues: rows(v, "tasks").map((o) => issue(o, p)).filter((x) => x.id && fits(x)), ...(next ? { next } : {}) };
    },
    head: async (at) => issue(await one(at, FIELDS)),
    async detail(at) {
      const o = await one(at, `${FIELDS},notes,num_subtasks,parent.name,parent.permalink_url,parent.completed,dependencies.name,dependencies.completed,dependencies.permalink_url`, { include_subtasks: true });
      const missing: string[] = [];
      const rel = (kind: IssueRelation["kind"]) => (x: Record<string, unknown>): IssueRelation => ({ kind, key: `#${idOf(x).slice(-6)}`, title: str(x.name), url: str(x.permalink_url) || `${site}/0/0/${idOf(x)}`, done: x.completed === true });
      const said = await part("comments", missing, { list: [], more: false }, () => talk(at));
      const files = await part("files", missing, [], async () => rows(await mcp.read("get_attachments", { "parent!": gid(at), limit: 100, opt_fields: "name,size,permanent_url,host" }), "attachments").map((a) => ({ id: idOf(a), name: str(a.name), size: Number(a.size ?? 0), url: str(a.permanent_url) || str(a.view_url) })));
      return {
        ...issue(o), body: str(o.notes), comments: said.list, moreComments: said.more,
        relations: [...(idOf(rec(o.parent)) ? [rel("parent")(rec(o.parent))] : []), ...rows(o.subtasks).map(rel("sub")), ...arr(o.dependencies).map(rel("blocked_by"))], files, missing,
      };
    },
    async states(project) {
      const done: IssueState = { id: DONE, name: "Done", group: "done" };
      const open: IssueState = { id: OPEN, name: "Open", group: "todo" };
      if (!project.id || !(await intoSection())) return [open, done];
      const v = await mcp.read("get_project", { "project_id|project_gid!": gid(project.id), include_sections: true, opt_fields: "name" });
      const found = rows(rec(v).sections ?? rec(thing(v, "project")).sections);
      return [...(found.length ? found.map((s): IssueState => ({ id: idOf(s), name: str(s.name), group: "todo" })) : [open]), done];
    },
    async setState(at, state, project) {
      if (state === DONE || state === OPEN) return update(at, { completed: state === DONE });
      const names = await intoSection();
      if (!names || !project.id) throw new IssueError("unsupported", "section");
      if ((await one(at, "completed")).completed === true) await update(at, { completed: false });
      await update(at, { add_projects: [{ [names.project]: gid(project.id), [names.section]: gid(state) }] });
    },
    async comment(at, text) {
      await mcp.write("add_comment", { "task_id|task_gid!": gid(at), "text!": text });
    },
    comments: async (at) => (await talk(at)).list,
    async file(at, id, max) {
      // The id came from outside: only a file of this very task.
      const a = rows(await mcp.read("get_attachments", { "parent!": gid(at), limit: 100, opt_fields: "name,download_url" }), "attachments").find((x) => idOf(x) === gid(id));
      if (!a?.download_url) throw new IssueError("not_found");
      return http.file(str(a.download_url), max, { elsewhere: true, open: (h) => !isPrivateHost(h) && h.includes(".") });
    },
  };
}
