import type { IssueComment, IssueProject, IssueRelation, IssueState } from "../../src/shared/issues";
import { issueUid, matchesText } from "../../src/shared/issues";
import { isPrivateHost } from "../../src/shared/connections";
import { arr, part, rec, str, time, type Adapter, type AdapterInput, type Found } from "./adapter";
import { IssueError } from "./http";

/** https://developers.asana.com/reference — there is no server of one's own. */
export const ASANA_BASE = "https://app.asana.com/api/1.0";
export const asanaHeaders = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

const FIELDS = "name,completed,due_on,modified_at,permalink_url,assignee.name,tags.name,projects.name,projects.permalink_url,memberships.project.gid,memberships.section.name,memberships.section.gid";
const DONE = "done";
const OPEN = "open";

export function asana({ http, site, connection }: AdapterInput): Adapter {
  const gid = (v: string): string => { if (!/^\d+$/.test(v)) throw new IssueError("bad_request", v); return v; };
  type List = { data: unknown; next_page?: { offset?: string } | null };
  const toProject = (p: Record<string, unknown>): IssueProject => ({ id: str(p.gid), key: str(p.name), name: str(p.name), url: str(p.permalink_url) || `${site}/0/${str(p.gid)}` });
  /** A task has no states of its own: it is done or not, and stands in a section of each of its projects. */
  const issue = (o: Record<string, unknown>, within = ""): Found => {
    const m = arr(o.memberships).find((x) => !within || str(rec(x.project).gid) === within);
    const section = rec(m?.section);
    const p = arr(o.projects).find((x) => !within || str(x.gid) === within) ?? {};
    const who = rec(o.assignee);
    const state: IssueState = o.completed ? { id: DONE, name: "Done", group: "done" } : section.gid ? { id: str(section.gid), name: str(section.name), group: "todo" } : { id: OPEN, name: "Open", group: "todo" };
    return {
      uid: issueUid("asana", site, str(o.gid)), service: "asana", site, id: str(o.gid), at: str(o.gid), key: `#${str(o.gid).slice(-6)}`, title: str(o.name), url: str(o.permalink_url),
      state, priority: "", due: str(o.due_on), labels: arr(o.tags).map((t) => str(t.name)).filter(Boolean),
      people: who.gid ? [{ id: str(who.gid), name: str(who.name) }] : [], mine: str(who.gid) === connection.account.id, project: toProject(p), updatedAt: time(o.modified_at),
    };
  };
  const data = async (at: string, query?: Record<string, string | number | boolean | undefined>): Promise<Record<string, unknown>> => rec((await http.get<{ data: unknown }>(at, query)).data);
  const all = async (at: string, query: Record<string, string | number | boolean | undefined>, pages: number): Promise<{ list: Array<Record<string, unknown>>; next?: string }> => {
    const list: Array<Record<string, unknown>> = [];
    let offset = query.offset as string | undefined;
    for (let n = 0; n < pages; n++) {
      const r = await http.get<List>(at, { limit: 100, ...query, offset });
      list.push(...arr(r.data));
      offset = r.next_page?.offset;
      if (!offset) break;
    }
    return { list, ...(offset ? { next: offset } : {}) };
  };
  let spaces: string[] | null = null;
  const workspaces = async (): Promise<string[]> => (spaces ??= arr((await data("/users/me", { opt_fields: "workspaces.gid" })).workspaces).map((w) => str(w.gid)));

  async function talk(at: string): Promise<{ list: IssueComment[]; more: boolean }> {
    // Newest first is not on offer everywhere: the pages are read to the end, as far as that is reasonable.
    const r = await all(`/tasks/${gid(at)}/stories`, { opt_fields: "text,created_at,created_by.name,type" }, 5);
    const said = r.list.filter((s) => s.type === "comment").map((s): IssueComment => ({ id: str(s.gid), author: str(rec(s.created_by).name), mine: str(rec(s.created_by).gid) === connection.account.id, text: str(s.text), at: time(s.created_at) }));
    return { list: said.slice(-100), more: said.length > 100 || Boolean(r.next) };
  }

  return {
    async me() {
      const u = await data("/users/me", { opt_fields: "name,workspaces.gid" });
      spaces = arr(u.workspaces).map((w) => str(w.gid));
      // A personal token can do all its owner can.
      return { account: { id: str(u.gid), name: str(u.name) }, mayWrite: true };
    },
    async projects(text) {
      const out: IssueProject[] = [];
      for (const w of (await workspaces()).slice(0, 5)) out.push(...(await all(`/workspaces/${gid(w)}/projects`, { archived: false, opt_fields: "name,permalink_url" }, 5)).list.map(toProject));
      return out.filter((p) => p.name.toLowerCase().includes(text.trim().toLowerCase()));
    },
    async list(q) {
      // "now": without anything that was completed before.
      const since = q.open ? { completed_since: "now" } : {};
      const fits = (x: Found): boolean => (x.state.group === "done") !== q.open && (!q.text || matchesText(x, q.text));
      if (q.project) {
        const p = gid(q.project.id);
        const r = await all("/tasks", { project: p, ...since, opt_fields: FIELDS, offset: q.cursor }, 1);
        return { issues: r.list.map((o) => issue(o, p)).filter(fits), ...(r.next ? { next: r.next } : {}) };
      }
      const [w, from] = (q.cursor ?? "").split("|");
      const list = await workspaces();
      const i = Math.max(0, list.indexOf(w ?? ""));
      const out: Found[] = [];
      for (let k = i; k < list.length; k++) {
        const r = await all("/tasks", { assignee: "me", workspace: gid(list[k]!), ...since, opt_fields: FIELDS, offset: k === i ? from || undefined : undefined }, 1);
        out.push(...r.list.map((o) => issue(o)).filter(fits));
        if (r.next) return { issues: out, next: `${list[k]}|${r.next}` };
      }
      return { issues: out };
    },
    head: async (at) => issue(await data(`/tasks/${gid(at)}`, { opt_fields: FIELDS })),
    async detail(at) {
      const o = await data(`/tasks/${gid(at)}`, { opt_fields: `${FIELDS},notes,num_subtasks,parent.name,parent.permalink_url,parent.completed` });
      const missing: string[] = [];
      const rel = (kind: IssueRelation["kind"]) => (x: Record<string, unknown>): IssueRelation => ({ kind, key: `#${str(x.gid).slice(-6)}`, title: str(x.name), url: str(x.permalink_url), done: x.completed === true });
      const f = { opt_fields: "name,completed,permalink_url" };
      const said = await part("comments", missing, { list: [], more: false }, () => talk(at));
      const subs = Number(o.num_subtasks ?? 0) ? await part("subs", missing, [], async () => (await all(`/tasks/${at}/subtasks`, f, 1)).list.map(rel("sub"))) : [];
      const blocked = await part("blocks", missing, [], async () => (await all(`/tasks/${at}/dependencies`, f, 1)).list.map(rel("blocked_by")));
      const files = await part("files", missing, [], async () => (await all("/attachments", { parent: at, opt_fields: "name,size,permanent_url,host" }, 1)).list.map((a) => ({ id: str(a.gid), name: str(a.name), size: Number(a.size ?? 0), url: str(a.permanent_url) })));
      return { ...issue(o), body: str(o.notes), comments: said.list, moreComments: said.more, relations: [...(rec(o.parent).gid ? [rel("parent")(rec(o.parent))] : []), ...subs, ...blocked], files, missing };
    },
    async states(project) {
      const r = await all(`/projects/${gid(project.id)}/sections`, { opt_fields: "name" }, 1);
      return [...r.list.map((s): IssueState => ({ id: str(s.gid), name: str(s.name), group: "todo" })), { id: DONE, name: "Done", group: "done" }];
    },
    async setState(at, state) {
      if (state === DONE || state === OPEN) return void (await http.ask("PUT", `/tasks/${gid(at)}`, { body: { data: { completed: state === DONE } } }));
      if ((await data(`/tasks/${gid(at)}`, { opt_fields: "completed" })).completed === true) await http.ask("PUT", `/tasks/${gid(at)}`, { body: { data: { completed: false } } });
      await http.ask("POST", `/sections/${gid(state)}/addTask`, { body: { data: { task: at } } });
    },
    async comment(at, text) {
      await http.ask("POST", `/tasks/${gid(at)}/stories`, { body: { data: { text } } });
    },
    comments: async (at) => (await talk(at)).list,
    async file(_at, id, max) {
      const a = await data(`/attachments/${gid(id)}`, { opt_fields: "download_url,parent.gid" });
      // The id came from outside: only a file of this very task.
      if (str(rec(a.parent).gid) !== _at || !a.download_url) throw new IssueError("not_found");
      return http.file(str(a.download_url), max, { elsewhere: true, open: (h) => !isPrivateHost(h) && h.includes(".") });
    },
  };
}
