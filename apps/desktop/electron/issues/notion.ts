/** Pages of Notion as material and as requests: found by words or below a linked page or database, reported to as a comment. */
import type { IssueComment, IssueProject } from "../../src/shared/issues";
import { issueUid } from "../../src/shared/issues";
import { lacking, part, rec, rows, str, thing, time, type Adapter, type Found, type McpInput } from "./adapter";
import { IssueError } from "./http";

/** https://developers.notion.com/guides/mcp — only these are ever called. */
export const NOTION_TOOLS = { read: ["notion-get-self", "notion-search", "notion-fetch", "notion-get-comments"], write: ["notion-create-comment"] };

/** Notion writes the same number with and without dashes. */
export const pageId = (v: string): string => /([0-9a-f]{32})/i.exec(v.replace(/-/g, ""))?.[1]?.toLowerCase() ?? "";
const content = (s: string): string => (/<content>\s*([\s\S]*?)\s*<\/content>/i.exec(s)?.[1] ?? s).trim();
const untag = (s: string): string => s.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();

/** Comments come as marked-up text: one element each, with who and when in its attributes. */
export function commentsOf(v: unknown): IssueComment[] {
  const list = rows(v, "comments");
  if (list.length) return list.map((c) => ({ id: str(c.id), author: str(rec(c.created_by ?? c.author).name), mine: false, text: str(c.text) || str(c.content), at: time(c.created_time ?? c.datetime) }));
  const raw = typeof v === "string" ? v : str(rec(v).text) || str(rec(v).content) || str(rec(v).comments) || str(rec(v).result);
  const at = (tag: string, name: string): string => new RegExp(`\\b${name}="([^"]*)"`, "i").exec(tag)?.[1] ?? "";
  return [...raw.matchAll(/<comment\b([^>]*)>([\s\S]*?)<\/comment>/gi)].map((m, i) => ({
    id: at(m[1]!, "id") || String(i), author: at(m[1]!, "user-name") || at(m[1]!, "author") || at(m[1]!, "user-url"), mine: at(m[1]!, "by-you") === "true", text: untag(m[2]!), at: time(at(m[1]!, "datetime") || at(m[1]!, "created-time") || at(m[1]!, "created_time")),
  }));
}

export function notion({ mcp, site, connection, hint }: McpInput): Adapter {
  const need = (v: string): string => { const id = pageId(v); if (!id) throw new IssueError("bad_request"); return id; };
  const link = (id: string): string => `${site}/${id}`;
  const found = (o: Record<string, unknown>, p?: IssueProject): Found | null => {
    const id = pageId(str(o.id)) || pageId(str(o.url));
    if (!id) return null;
    return {
      uid: issueUid("notion", site, id), service: "notion", site, id, at: id, key: "", title: str(o.title) || "Notion", url: /^https:\/\/(www\.|app\.)?notion\.(so|com)\//.test(str(o.url)) ? str(o.url) : link(id), state: { id: "", name: "", group: "todo" },
      priority: "", due: "", labels: [], people: [], mine: false, project: p ?? { id, key: "", name: str(o.title), url: link(id) }, updatedAt: time(o.page_last_edited_at ?? o.last_edited_time ?? o.timestamp),
    };
  };
  async function page(at: string): Promise<{ found: Found; body: string }> {
    const o = thing(await mcp.read("notion-fetch", { "id!": need(at) }), "page");
    const f = found({ ...o, id: need(at) });
    if (!f) throw new IssueError("gone");
    return { found: f, body: content(str(o.text) || str(o.content)) };
  }
  // A server that cannot stay within the page or database is not asked at all: it would answer from everywhere.
  const search = async (text: string, within?: IssueProject): Promise<Array<Record<string, unknown>>> =>
    rows(await mcp.read("notion-search", { "query!": text || within?.name || "", query_type: "internal", page_size: 25, ...(within?.key === "database" ? { "data_source_url!": `collection://${within.id}` } : within ? { "page_url!": within.id } : {}) }));
  const talk = async (at: string): Promise<IssueComment[]> => commentsOf(await mcp.read("notion-get-comments", { "page_id|id!": need(at) }));

  return {
    async me() {
      const v = await mcp.read("notion-get-self").catch((e: unknown) => { if (hint?.userId && e instanceof IssueError && e.code === "unsupported") return {}; throw e; });
      const user = rec(rec(v).user);
      const w = rec(rec(v).workspace);
      const lacks = await lacking(mcp, { comments: ["notion-get-comments"], write: ["notion-create-comment"] });
      const space = { id: str(w.id) || hint?.spaceId || "", name: str(w.name) || hint?.spaceName || "" };
      return { account: { id: str(user.id) || hint?.userId || "", name: str(user.name) || hint?.userName || str(user.email) || space.name }, ...(space.id ? { space } : {}), mayWrite: !lacks.includes("write"), lacks };
    },
    projects: async (text) => (text.trim() ? await search(text.trim()) : []).flatMap((o) => {
      const id = pageId(str(o.id)) || pageId(str(o.url));
      return id ? [{ id, key: /database|data_source|collection/i.test(str(o.type)) ? "database" : "", name: str(o.title) || id, url: str(o.url) || link(id) }] : [];
    }),
    async list(q) {
      // Nothing is assigned to anybody here: pages are looked for, or belong to what the project is linked with.
      if (!q.open || (!q.project && !q.text)) return { issues: [] };
      return { issues: (await search(q.text, q.project)).map((o) => found(o, q.project)).filter((x): x is Found => x !== null) };
    },
    head: async (at) => (await page(at)).found,
    async detail(at) {
      const p = await page(at);
      const missing: string[] = [];
      const comments = await part("comments", missing, [], () => talk(at));
      return { ...p.found, body: p.body, comments, moreComments: false, relations: [], files: [], missing };
    },
    states: async () => [],
    setState: async () => { throw new IssueError("unsupported"); },
    async comment(at, text) {
      // The tool has changed its words before: its own description says which it takes.
      const props = (await mcp.schema("notion-create-comment"))?.inputSchema?.properties ?? {};
      const where = "parent" in props && !("page_id" in props) ? { "parent!": { page_id: need(at) } } : { "page_id|id!": need(at) };
      const what = !Object.keys(props).length || "rich_text" in props ? { "rich_text!": [{ text: { content: text } }] } : { "markdown|content|text!": text };
      await mcp.write("notion-create-comment", { ...where, ...what });
    },
    comments: talk,
    file: async () => { throw new IssueError("unsupported"); },
  };
}
