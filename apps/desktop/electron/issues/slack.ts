/**
 * Messages in Slack. There is nothing like a state or a person in charge: a message, with its thread, becomes work
 * only when the user takes it over. Nothing is read in the background but the threads of open tasks.
 */
import type { IssueComment, IssueProject } from "../../src/shared/issues";
import { issueUid } from "../../src/shared/issues";
import { arr, lacking, plainWords, rec, str, type Adapter, type Found, type McpInput } from "./adapter";
import { IssueError } from "./http";

/** https://docs.slack.dev/ai/slack-mcp-server — only these are ever called. */
export const SLACK_TOOLS = {
  read: ["slack_read_user_profile", "slack_list_user_channels", "slack_search_channels", "slack_search_public_and_private", "slack_search_public", "slack_read_channel", "slack_read_thread"],
  write: ["slack_send_message"],
};

export type Said = { channel: string; channelName: string; ts: string; thread: string; from: string; fromId: string; text: string; url: string; replies: number; /** Several messages as they came, because they could not be told apart. */ unsure?: boolean };

/** Slack answers with text made for an AI to read, sometimes inside JSON. */
export function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  const o = rec(v);
  for (const k of ["results", "messages", "result", "text", "content", "data"]) if (typeof o[k] === "string") return o[k] as string;
  return "";
}
/** Where the next page begins: a field of its own, or said in the words around the list. */
export const cursorOf = (v: unknown): string => {
  const o = rec(v);
  const own = str(o.next_cursor) || str(rec(o.response_metadata).next_cursor) || str(rec(o.pagination_info).next_cursor);
  // Only what stands around the messages: a message may speak of cursors as well.
  const said = str(o.pagination_info) || textOf(v).trimEnd().split("\n").at(-1)!;
  return own || (/cursor\W{1,6}([\w=+/-]{6,})/i.exec(said)?.[1] ?? "");
};

const LINE = /^\s*(?:[-*]\s+)?\**(Channel|From|User|Author|Time|Message[_ ]ts|Message TS|TS|Thread[_ ]ts|Permalink|Link|Replies|Reply count|Thread|Text|Message|Files|Reactions|Participants|Context before|Context after)\**\s*:\**\s*(.*)$/i;
const TS = /\b(\d{9,11}\.\d{6})\b/;
const ID = (kind: string): RegExp => new RegExp(`\\b([${kind}][A-Z0-9]{7,14})\\b`);

const HEADS = {
  result: /^\s*#{2,4}\s*(?:Result|Message)\s+(\d+)\s+of\s+(\d+)\b/i,
  parent: /^\s*={3,}\s*THREAD PARENT MESSAGE\b/i,
  replies: /^\s*={3,}\s*THREAD REPLIES\b/i,
  reply: /^\s*-{3,}\s*(?:Reply|Message)\s+(\d+)\s+of\s+(\d+)\b/i,
  message: /^\s*={3,}\s*Message from\s/i,
};
type Head = { kind: keyof typeof HEADS; line: number; n: number; of: number };

/**
 * Where each message begins. People can write lines that look like a heading, so one counts only in the kind of answer
 * it belongs to, with fields below it, and in its turn. `unsure`: from that line on two readings are possible.
 */
function headsOf(lines: string[]): { heads: Head[]; unsure: number } {
  const all: Head[] = [];
  lines.forEach((l, line) => {
    for (const kind of Object.keys(HEADS) as Head["kind"][]) {
      const m = HEADS[kind].exec(l);
      if (!m) continue;
      const below = lines.slice(line + 1).find((x) => x.trim()) ?? "";
      if (kind === "replies" || LINE.test(below)) all.push({ kind, line, n: Number(m[1] ?? 0), of: Number(m[2] ?? 0) });
      return;
    }
  });
  const first = all[0];
  if (!first) return { heads: [], unsure: lines.length };
  if (first.kind === "result" || first.kind === "message") return { heads: all.filter((h) => h.kind === first.kind), unsure: lines.length };
  const parts = all.filter((h) => h.kind === "replies");
  let unsure = parts.length > 1 ? parts[0]!.line : lines.length;
  const from = parts[0]?.line ?? -1;
  const replies = all.filter((h) => h.kind === "reply" && h.line > from);
  // An answer to a message without a part for answers is something the message says.
  if (first.kind === "parent" && !parts.length && replies.length) unsure = replies[0]!.line;
  const of = replies[0]?.of ?? 0;
  const fit = replies.filter((h) => h.of === of && h.n >= 1 && h.n <= of);
  const heads: Head[] = [...(first.kind === "parent" ? [first] : []), ...parts.slice(0, 1)];
  fit.forEach((h, i) => {
    // The same number twice, or one out of turn: one of them was written by somebody.
    if (fit.some((x) => x !== h && x.n === h.n) || (i > 0 && h.n !== fit[i - 1]!.n + 1)) unsure = Math.min(unsure, h.line);
    heads.push(h);
  });
  return { heads: heads.filter((h) => h.line < unsure).sort((x, y) => x.line - y.line), unsure };
}

/**
 * The messages in such a text. Fields ("From: …") stand above the message and are read by what they are called. In a
 * search the message comes after "Text:", in a thread or channel after its "Message TS:". From there on every line
 * is the message, whatever it looks like. `within`: the channel that was asked for; nothing in the text changes it.
 */
export function parseSaid(raw: string, within: { channel?: string; name?: string } = {}): Said[] {
  const out: Said[] = [];
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const { heads, unsure } = headsOf(lines);
  const marks = heads.length ? heads : [{ kind: "message" as const, line: -1, n: 0, of: 0 }];
  // The answer's own words before the first message may name the channel.
  const before = lines.slice(0, Math.max(0, heads[0]?.line ?? 0)).join("\n");
  const named = within.name || (/channel:?\s*#?([^\s(]+)\s*\(/i.exec(before)?.[1] ?? "");
  marks.forEach((h, i) => {
    if (h.kind === "replies") return;
    const said: Said = { channel: within.channel ?? "", channelName: named, ts: "", thread: "", from: "", fromId: "", text: "", url: "", replies: 0 };
    const own = lines[h.line] ?? "";
    if (h.kind === "message") {
      // "=== Message from Kim (U…) at … ===" carries what others put on lines.
      said.from = /message from\s+(.+?)\s*(?:\(|at\b|=|$)/i.exec(own)?.[1]?.trim() ?? "";
      said.fromId = ID("UW").exec(own)?.[1] ?? "";
      said.ts = TS.exec(own)?.[1] ?? "";
    }
    const rest = lines.slice(h.line + 1, Math.min(marks[i + 1]?.line ?? lines.length, unsure));
    const search = h.kind === "result" || !heads.length;
    let k = 0;
    for (; k < rest.length; k++) {
      if (!search && said.ts) break;
      const f = LINE.exec(rest[k]!);
      if (!f) { if (said.ts && rest[k]!.trim()) break; continue; }
      const value = f[2]!;
      const name = f[1]!.toLowerCase().replace(/ /g, "_");
      if (name === "text" || name === "message") { rest[k] = value; break; }
      switch (name) {
        case "channel":
          if (!within.channel) said.channel = ID("CDG").exec(value)?.[1] ?? said.channel;
          said.channelName = value.replace(/\(.*$/, "").replace(/[*`#]/g, "").trim() || said.channelName;
          break;
        case "from": case "user": case "author": said.fromId = ID("UWB").exec(value)?.[1] ?? ""; said.from = value.replace(/\(.*$/, "").replace(/<@[^>]*>|[*`]/g, "").trim(); break;
        case "message_ts": case "ts": said.ts = TS.exec(value)?.[1] ?? said.ts; break;
        case "thread_ts": said.thread = TS.exec(value)?.[1] ?? ""; break;
        case "permalink": case "link": said.url = /https:\/\/[\w.-]+\.slack\.com\/[^\s)>\]"|]+/.exec(value)?.[0] ?? said.url; break;
        case "replies": case "reply_count": case "thread": said.replies = Number(/\d+/.exec(value)?.[0] ?? 0); break;
        default: break;
      }
    }
    const body = rest.slice(k).join("\n").trimEnd();
    said.text = (search ? body.replace(/(?:^|\n)\s*(?:-{3,}|={3,})$/, "") : body).replace(/^(?:[ \t]*\n)+/, "").trimEnd();
    said.thread ||= /[?&]thread_ts=(\d{9,11}\.\d{6})/.exec(said.url)?.[1] ?? "";
    if (!said.ts) { const p = /\/p(\d{10})(\d{6})\b/.exec(said.url); if (p) said.ts = `${p[1]}.${p[2]}`; }
    said.channel ||= /\/archives\/([CDG][A-Z0-9]+)/.exec(said.url)?.[1] ?? "";
    // The same number twice in a search: whose words these are cannot be said.
    if (h.kind === "result" && heads.some((x) => x !== h && x.n === h.n)) said.from = said.fromId = "";
    if (said.ts && said.channel) out.push(said);
  });
  const left = lines.slice(unsure).join("\n").trim();
  const last = out.at(-1);
  if (left && last) out.push({ ...last, from: "", fromId: "", text: left, unsure: true });
  return out;
}

/** What a message says in one line. */
const lineOf = (s: string): string => plain(s).split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 120) ?? "";
/** Slack's own way of writing links and names, as people see it. */
export const plain = (s: string): string => s.replace(/<(https?:\/\/[^|>\s]+)\|([^>]+)>/g, "[$2]($1)").replace(/<(https?:\/\/[^>\s]+)>/g, "$1").replace(/<@[UW][A-Z0-9]+\|([^>]+)>/g, "@$1").replace(/<#[CDG][A-Z0-9]+\|([^>]+)>/g, "#$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** Nothing Drift writes may call a whole channel or a person who was not meant to be. */
export const quiet = (s: string): string => s.replace(/<(?=[!@#])/g, "<\u200b").replace(/@(?=[\w가-힣])/g, "@\u200b");

export function slack({ mcp, site, connection, granted, hint }: McpInput): Adapter {
  const team = /\/client\/([A-Z0-9]+)$/.exec(site)?.[1] ?? connection.space?.id ?? "";
  const kinds = connection.dm ? "public_channel,private_channel,mpim,im" : "public_channel,private_channel";
  const split = (at: string): { channel: string; ts: string } => {
    const m = /^([CDG][A-Z0-9]{5,20})\/(\d{9,11}\.\d{6})$/.exec(at);
    if (!m) throw new IssueError("bad_request", at.slice(0, 40));
    return { channel: m[1]!, ts: m[2]! };
  };
  const timeOf = (ts: string): number => Math.round(Number(ts) * 1000) || 0;
  const place = (channel: string, name: string): IssueProject => {
    const n = name.replace(/^#/, "") || channel;
    return { id: channel, key: channel.startsWith("C") || channel.startsWith("G") ? `#${n}` : n, name: channel.startsWith("C") || channel.startsWith("G") ? `#${n}` : n, url: team ? `https://app.slack.com/client/${team}/${channel}` : "" };
  };
  const me = connection.account.id;
  /** The thread a message belongs to is what is taken over; an answer in it is not work of its own. */
  const issue = (x: Said): Found => {
    const ts = x.thread || x.ts;
    const p = place(x.channel, x.channelName);
    return {
      uid: issueUid("slack", site, `${x.channel}/${ts}`), service: "slack", site, id: `${x.channel}/${ts}`, at: `${x.channel}/${ts}`, key: p.name, title: lineOf(x.text) || p.name,
      url: x.url || (team ? `https://app.slack.com/client/${team}/${x.channel}/thread/${x.channel}-${ts}` : ""), state: { id: "", name: "", group: "todo" }, priority: "", due: "", labels: [], people: [],
      mine: Boolean(me) && x.text.includes(`<@${me}`), project: p, updatedAt: timeOf(x.ts), from: x.from,
    };
  };
  async function thread(at: string): Promise<{ all: Said[]; more: boolean }> {
    const { channel, ts } = split(at);
    const all = new Map<string, Said>();
    let cursor = "";
    for (let i = 0; i < 5; i++) {
      const v = await mcp.read("slack_read_thread", { "channel_id!": channel, "message_ts!": ts, limit: 100, cursor, response_format: "detailed" });
      for (const m of parseSaid(textOf(v), { channel })) all.set(m.unsure ? `${m.ts} unsure` : m.ts, m);
      const next = cursorOf(v);
      if (!next || next === cursor) { cursor = ""; break; }
      cursor = next;
    }
    const list = [...all.values()].sort((a, b) => Number(a.ts) - Number(b.ts));
    if (!list.length) throw new IssueError("gone");
    return { all: list, more: Boolean(cursor) };
  }
  const head = (all: Said[], at: string): Found => {
    const { ts } = split(at);
    const first = all.find((m) => m.ts === ts && !m.unsure) ?? all[0]!;
    return { ...issue({ ...first, thread: ts }), updatedAt: timeOf(all.at(-1)!.ts) };
  };

  return {
    async me() {
      const v = await mcp.read("slack_read_user_profile", { response_format: "concise" });
      const o = rec(v);
      const said = textOf(v) || JSON.stringify(v);
      const id = hint?.userId || str(o.user_id) || str(o.id) || (/user[_ ]?id\W+([UW][A-Z0-9]{5,})/i.exec(said)?.[1] ?? "") || (ID("UW").exec(said)?.[1] ?? "") || me;
      const name = hint?.userName || str(o.real_name) || str(o.name) || (/(?:real[_ ]?name|display[_ ]?name|username|name)\W{1,6}([^\n",*]+)/i.exec(said)?.[1]?.trim() ?? "") || connection.account.name || id;
      const lacks = await lacking(mcp, { search: ["slack_search_public_and_private", "slack_search_public"], projects: ["slack_list_user_channels", "slack_search_channels"], write: ["slack_send_message"] });
      const space = hint?.spaceId ? { id: hint.spaceId, name: hint.spaceName ?? "" } : connection.space;
      const scope = granted();
      return { account: { id, name }, ...(space ? { space, ...(/^[A-Z0-9]+$/.test(space.id) ? { site: `https://app.slack.com/client/${space.id}` } : {}) } : {}), mayWrite: !lacks.includes("write") && (!scope || /\bchat:write\b/.test(scope)), lacks };
    },
    async projects(text) {
      const words = text.trim().replace(/^#/, "");
      const v = await mcp.read("slack_list_user_channels|slack_search_channels", { name_prefix: words, ...(words ? { keywords: [words] } : {}), exclude_archived: true, types: kinds, channel_types: "public_channel,private_channel", limit: 200 });
      return channelsOf(v).map((c) => place(c.id, c.name)).filter((p) => p.name.toLowerCase().includes(words.toLowerCase()));
    },
    async list(q) {
      // A message is never "done".
      if (!q.open) return { issues: [] };
      if (q.project && !q.text) {
        const v = await mcp.read("slack_read_channel", { "channel_id!": q.project.id, limit: 50, cursor: q.cursor, response_format: "detailed" });
        const next = cursorOf(v);
        return { issues: once(parseSaid(textOf(v), { channel: q.project.id, name: q.project.name })), ...(next ? { next } : {}) };
      }
      const where = q.project ? `in:<#${q.project.id}>` : q.text ? "" : `<@${me}>`;
      if (!q.text && !me) return { issues: [] };
      const text = q.project ? plainWords(q.text) : q.text;
      const words = (text.match(/"[^"]+"|\S+/g) ?? []).slice(0, 10);
      const v = await mcp.read("slack_search_public_and_private|slack_search_public", {
        ...(q.text ? { keywords: words, filters: where } : { filters: `to:<@${me}>`, keywords: [] }), query: [text, where].filter(Boolean).join(" "),
        channel_types: kinds, content_types: "messages", include_context: false, sort: "timestamp", limit: 20, cursor: q.cursor, response_format: "detailed",
      });
      const next = cursorOf(v);
      // Each result says its channel. One that names another, or none, is not from the one that was asked for.
      const said = parseSaid(textOf(v)).filter((x) => !q.project || x.channel === q.project.id);
      return { issues: once(said).map((x) => (q.text || q.project ? x : { ...x, mine: true })), ...(next && next !== q.cursor ? { next } : {}) };
    },
    head: async (at) => head((await thread(at)).all, at),
    async detail(at) {
      const { all, more } = await thread(at);
      const h = head(all, at);
      const { ts } = split(at);
      return {
        ...h, body: plain(all.find((m) => m.ts === ts && !m.unsure)?.text ?? all[0]!.text), moreComments: more, relations: [], files: [], missing: all.some((m) => m.unsure) ? ["authors"] : [],
        comments: all.filter((m) => m.ts !== ts || m.unsure).map((m): IssueComment => ({ id: m.unsure ? `${m.ts} unsure` : m.ts, author: m.unsure ? "?" : m.from || m.fromId, mine: m.fromId === me, text: plain(m.text), at: timeOf(m.ts) })),
      };
    },
    states: async () => [],
    setState: async () => { throw new IssueError("unsupported"); },
    async comment(at, text) {
      const { channel, ts } = split(at);
      await mcp.write("slack_send_message", { "channel_id!": channel, "thread_ts!": ts, "message|text!": quiet(text) });
    },
    comments: async (at) => (await thread(at)).all.map((m) => ({ id: m.ts, author: m.from, mine: m.fromId === me, text: m.text, at: timeOf(m.ts) })),
    file: async () => { throw new IssueError("unsupported"); },
  };

  /** One entry per thread, whichever of its messages came up. */
  function once(all: Said[]): Found[] {
    const seen = new Set<string>();
    return all.map(issue).filter((x) => !seen.has(x.uid) && seen.add(x.uid));
  }
}

/** Channels out of an answer that is a list, or a text with a block or a line for each. */
export function channelsOf(v: unknown): Array<{ id: string; name: string }> {
  const o = rec(v);
  const list = Array.isArray(v) ? arr(v) : Array.isArray(o.channels) ? arr(o.channels) : Array.isArray(o.results) ? arr(o.results) : [];
  if (list.length) return list.map((c) => ({ id: str(c.id) || str(c.channel_id), name: str(c.name) || str(c.channel_name) || str(c.user) })).filter((c) => c.id);
  const out = new Map<string, string>();
  let name = "";
  for (const l of (textOf(v) || str(o.channels)).split("\n")) {
    const id = /\b([CDG][A-Z0-9]{7,14})\b/.exec(l)?.[1];
    const named = /^\s*(?:#{1,4}\s*)?(?:[-*]\s*)?\**(?:Channel |Display )?Name\**\s*:\**\s*(.+)$/i.exec(l)?.[1] ?? /#([\p{L}\p{N}_.-]+)/u.exec(l)?.[1] ?? "";
    if (named) name = named.replace(/\(.*$/, "").replace(/[*`#]/g, "").trim();
    if (id && !out.has(id)) out.set(id, name);
    else if (id && name && !out.get(id)) out.set(id, name);
    // The name may stand below the number.
    if (!id && named) { const last = [...out.entries()].at(-1); if (last && !last[1]) out.set(last[0], name); }
  }
  return [...out.entries()].map(([id, n]) => ({ id, name: n || id }));
}
