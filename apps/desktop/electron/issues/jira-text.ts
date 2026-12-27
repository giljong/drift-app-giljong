/** Jira Cloud keeps text as a tree (Atlassian Document Format), Data Center in a notation of its own. */
import { arr, rec, str } from "./adapter";

type Node = Record<string, unknown>;

function inline(nodes: Node[]): string {
  return nodes.map((n) => {
    const a = rec(n.attrs);
    if (n.type === "text") {
      let s = str(n.text);
      for (const m of arr(n.marks)) {
        if (m.type === "code") s = `\`${s}\``;
        else if (m.type === "strong") s = `**${s}**`;
        else if (m.type === "em") s = `*${s}*`;
        else if (m.type === "strike") s = `~~${s}~~`;
        else if (m.type === "link" && str(rec(m.attrs).href) !== s) s = `[${s}](${str(rec(m.attrs).href)})`;
      }
      return s;
    }
    if (n.type === "hardBreak") return "\n";
    if (n.type === "mention" || n.type === "status" || n.type === "emoji") return str(a.text) || str(a.shortName);
    if (n.type === "date") return a.timestamp ? new Date(Number(a.timestamp)).toISOString().slice(0, 10) : "";
    if (n.type === "inlineCard" || n.type === "blockCard") return str(a.url);
    return inline(arr(n.content));
  }).join("");
}
const indent = (s: string, by: string): string => s.split("\n").map((l, i) => (i && l ? by + l : l)).join("\n");

function block(n: Node): string {
  const kids = arr(n.content);
  const a = rec(n.attrs);
  switch (n.type) {
    case "paragraph": return inline(kids);
    case "heading": return `${"#".repeat(Math.min(6, Number(a.level) || 1))} ${inline(kids)}`;
    case "codeBlock": return `\`\`\`${str(a.language)}\n${inline(kids)}\n\`\`\``;
    case "blockquote": return blocks(kids).split("\n").map((l) => `> ${l}`).join("\n");
    case "rule": return "---";
    case "bulletList": return kids.map((k) => `- ${indent(blocks(arr(k.content), "\n"), "  ")}`).join("\n");
    case "orderedList": return kids.map((k, i) => `${i + (Number(a.order) || 1)}. ${indent(blocks(arr(k.content), "\n"), "   ")}`).join("\n");
    case "taskList": return kids.map((k) => (k.type === "taskList" ? indent(`  ${block(k)}`, "  ") : `- [${rec(k.attrs).state === "DONE" ? "x" : " "}] ${inline(arr(k.content))}`)).join("\n");
    case "decisionList": return kids.map((k) => `- ${inline(arr(k.content))}`).join("\n");
    case "table": {
      const rows = kids.map((r) => arr(r.content).map((c) => blocks(arr(c.content), " ").replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")));
      const line = (r: string[]): string => `| ${r.join(" | ")} |`;
      return rows.length ? [line(rows[0]!), line(rows[0]!.map(() => "---")), ...rows.slice(1).map(line)].join("\n") : "";
    }
    case "mediaSingle": case "mediaGroup": return kids.map((k) => (str(rec(k.attrs).alt) ? `[${str(rec(k.attrs).alt)}]` : "")).filter(Boolean).join(" ");
    case "blockCard": case "embedCard": return str(a.url);
    case "expand": case "nestedExpand": return [str(a.title), blocks(kids)].filter(Boolean).join("\n\n");
    default: return kids.some((k) => k.type === "text") ? inline(kids) : blocks(kids);
  }
}
const blocks = (nodes: Node[], between = "\n\n"): string => nodes.map(block).filter((s) => s !== "").join(between);
export const fromAdf = (doc: unknown): string => blocks(arr(rec(doc).content)).trim();

/** The little Markdown a report uses. What is not known stays as it was written. */
type Line = { kind: "h"; level: number; text: string } | { kind: "li"; text: string } | { kind: "code"; text: string; lang: string } | { kind: "p"; text: string };
function linesOf(md: string): Line[] {
  const out: Line[] = [];
  const src = md.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < src.length; i++) {
    const l = src[i]!;
    const fence = /^```(\w*)\s*$/.exec(l);
    if (fence) {
      const end = src.indexOf("```", i + 1);
      const to = end < 0 ? src.length : end;
      out.push({ kind: "code", text: src.slice(i + 1, to).join("\n"), lang: fence[1]! });
      i = to;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    const li = /^\s*[-*]\s+(.*)$/.exec(l);
    if (h) out.push({ kind: "h", level: h[1]!.length, text: h[2]! });
    else if (li) out.push({ kind: "li", text: li[1]! });
    else if (l.trim()) out.push({ kind: "p", text: l });
  }
  return out;
}
const SPAN = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s)>\]]+)/g;
function spans(s: string): Node[] {
  const out: Node[] = [];
  let at = 0;
  const plain = (t: string): void => { if (t) out.push({ type: "text", text: t }); };
  for (const m of s.matchAll(SPAN)) {
    plain(s.slice(at, m.index));
    if (m[1]) out.push({ type: "text", text: m[1], marks: [{ type: "code" }] });
    else if (m[2]) out.push({ type: "text", text: m[2], marks: [{ type: "strong" }] });
    else out.push({ type: "text", text: m[3], marks: [{ type: "link", attrs: { href: m[3] } }] });
    at = m.index + m[0].length;
  }
  plain(s.slice(at));
  return out;
}
export function toAdf(md: string): Node {
  const content: Node[] = [];
  for (const l of linesOf(md)) {
    if (l.kind === "h") content.push({ type: "heading", attrs: { level: Math.min(6, l.level + 1) }, content: spans(l.text) });
    else if (l.kind === "code") content.push({ type: "codeBlock", attrs: l.lang ? { language: l.lang } : {}, content: l.text ? [{ type: "text", text: l.text }] : [] });
    else if (l.kind === "p") content.push({ type: "paragraph", content: spans(l.text) });
    else {
      const item = { type: "listItem", content: [{ type: "paragraph", content: spans(l.text) }] };
      const list = content.at(-1);
      if (list?.type === "bulletList") (list.content as Node[]).push(item);
      else content.push({ type: "bulletList", content: [item] });
    }
  }
  return { type: "doc", version: 1, content };
}
export const toWiki = (md: string): string =>
  linesOf(md).map((l) => {
    // Curly and square brackets start macros, mentions and links there.
    const t = (s: string): string => s.replace(/([{}[\]])/g, "\\$1").replace(/\*\*([^*\n]+)\*\*/g, "*$1*");
    return l.kind === "h" ? `h${Math.min(6, l.level + 1)}. ${t(l.text)}` : l.kind === "li" ? `* ${t(l.text)}` : l.kind === "code" ? `{noformat}\n${l.text.replace(/\{noformat\}/g, "{ noformat }")}\n{noformat}` : `${t(l.text)}\n`;
  }).join("\n").trim();
