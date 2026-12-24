/**
 * Office files for tasks without an office suite or Python on the computer:
 * read the text of docx / xlsx / pptx, and make them from Markdown or CSV.
 * Pure conversion, no Electron; pictures and PDFs are in doc-window.ts.
 */
import { evaluator } from "../src/shared/formula";
import { AlignmentType, BorderStyle, Document, ExternalHyperlink, HeadingLevel, ImageRun, LevelFormat, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType, type IRunOptions } from "docx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { marked, type Token, type Tokens } from "marked";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import PptxGenJS from "pptxgenjs";

// ── reading ─────────────────────────────────────────────────────────────

const MAX_UNPACKED = 200 * 1024 * 1024;

/** The parts of an office file that match. Refuses archives that unpack to something absurd. */
function parts(file: Uint8Array, want: RegExp): Map<string, string> {
  let total = 0;
  const raw = unzipSync(file, {
    filter: (f) => {
      if (!want.test(f.name)) return false;
      total += f.originalSize;
      if (total > MAX_UNPACKED) throw new Error("The file is too large to read.");
      return true;
    },
  });
  return new Map(Object.entries(raw).map(([k, v]) => [k, strFromU8(v)]));
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s: string): string =>
  s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e] ?? m)));
const attr = (tag: string, name: string): string => unxml(tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? "");
const texts = (xml: string, tag: string): string => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, "g"))].map((m) => unxml(m[1]!)).join("");

/** Paragraphs and tables of a docx as Markdown-like text. */
export function readDocx(buf: Uint8Array): string {
  const files = parts(buf, /^word\/(document|numbering)\.xml$/);
  const xml = files.get("word/document.xml");
  if (!xml) throw new Error("Not a Word file.");
  const numbering = files.get("word/numbering.xml") ?? "";
  const bullets = new Set([...numbering.matchAll(/<w:abstractNum\s[^>]*w:abstractNumId="(\d+)"[\s\S]*?<\/w:abstractNum>/g)].filter((m) => /<w:lvl\s[^>]*w:ilvl="0"[\s\S]*?<w:numFmt w:val="bullet"/.test(m[0].split("</w:lvl>")[0]!)).map((m) => m[1]));
  const numbered = new Set([...numbering.matchAll(/<w:num\s[^>]*w:numId="(\d+)"[\s\S]*?<w:abstractNumId w:val="(\d+)"/g)].filter((m) => !bullets.has(m[2])).map((m) => m[1]!));
  const para = (p: string): string => {
    const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? "";
    const s = p
      .replace(/<w:tab\/>/g, "<w:t>\t</w:t>")
      .replace(/<w:br[^>]*\/>/g, "<w:t>\n</w:t>");
    const t = texts(s, "w:t").trim();
    if (!t) return "";
    const h = style.match(/(?:heading|제목)\s*(\d)/i)?.[1];
    if (h) return `${"#".repeat(Number(h))} ${t}`;
    if (/^title$/i.test(style)) return `# ${t}`;
    if (!/<w:numPr>/.test(p)) return t;
    return numbered.has(p.match(/<w:numId w:val="(\d+)"/)?.[1] ?? "") ? `1. ${t}` : `- ${t}`;
  };
  const out: string[] = [];
  const body = xml.replace(/<w:p(\s[^>]*)?\/>/g, "");
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[\s>][\s\S]*?<\/w:p>/g)) {
    if (m[0].startsWith("<w:tbl>")) {
      const rows = [...m[0].matchAll(/<w:tr[\s>][\s\S]*?<\/w:tr>/g)].map((r) =>
        [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) => [...c[0].matchAll(/<w:p[\s>][\s\S]*?<\/w:p>/g)].map((p) => para(p[0]).replace(/^([#-]+|1\.) /, "")).filter(Boolean).join(" ").replace(/\|/g, "\\|"))
      );
      out.push(rows.map((r, i) => `| ${r.join(" | ")} |${i === 0 ? `\n|${" --- |".repeat(r.length)}` : ""}`).join("\n"));
    } else {
      const t = para(m[0]);
      if (t) out.push(t);
    }
  }
  return out.join("\n\n").replace(/\n\n(?=(- |1\. ))/g, "\n");
}

const colName = (n: number): string => (n < 26 ? "" : colName(Math.floor(n / 26) - 1)) + String.fromCharCode(65 + (n % 26));

export type SheetText = { name: string; rows: string[][]; formulas: Array<{ cell: string; formula: string; value: string }> };

/** Excel's day 0; its imaginary 29 Feb 1900 is behind every date in use. */
const serialToDate = (n: number): string => {
  const d = new Date(Math.round((n - 25569) * 86_400_000));
  const iso = d.toISOString();
  return n % 1 ? iso.slice(0, 16).replace("T", " ") : iso.slice(0, 10);
};

export function readXlsx(buf: Uint8Array): SheetText[] {
  const p = parts(buf, /^xl\/(workbook\.xml|styles\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/);
  const book = p.get("xl/workbook.xml");
  if (!book) throw new Error("Not an Excel file.");
  const shared = [...(p.get("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]!.replace(/<rPh[\s\S]*?<\/rPh>/g, ""), "t"));
  const styles = p.get("xl/styles.xml") ?? "";
  const custom = new Map([...styles.matchAll(/<numFmt\s[^>]*>/g)].map((m) => [attr(m[0], "numFmtId"), attr(m[0], "formatCode")]));
  const formats = [...(styles.match(/<cellXfs[\s\S]*?<\/cellXfs>/)?.[0] ?? "").matchAll(/<xf\s[^>]*>/g)].map((m) => {
    const id = attr(m[0], "numFmtId");
    const code = (custom.get(id) ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, "");
    return { date: (Number(id) >= 14 && Number(id) <= 22) || /[ymd]/i.test(code), percent: id === "9" || id === "10" || code.includes("%") };
  });
  const rels = new Map([...(p.get("xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\s[^>]*>/g)].map((m) => [attr(m[0], "Id"), attr(m[0], "Target")]));
  return [...book.matchAll(/<sheet\s[^>]*>/g)].map((s) => {
    const target = (rels.get(attr(s[0], "r:id")) ?? "").replace(/^\/?(xl\/)?/, "");
    const xml = p.get(`xl/${target}`) ?? "";
    const sheet: SheetText = { name: attr(s[0], "name"), rows: [], formulas: [] };
    for (const c of xml.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1]!, "r");
      const pos = ref.match(/^([A-Z]+)(\d+)$/);
      if (!pos || !c[2]) continue;
      const col = [...pos[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      const row = Number(pos[2]) - 1;
      if (row > 100_000 || col > 1000) continue;
      const type = attr(c[1]!, "t");
      const v = c[2].match(/<v[^>]*>([^<]*)<\/v>/)?.[1];
      const fmt = formats[Number(attr(c[1]!, "s") || 0)];
      let value = type === "inlineStr" ? texts(c[2], "t") : type === "s" ? (shared[Number(v)] ?? "") : unxml(v ?? "");
      if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
      if (!type || type === "n") {
        if (value && fmt?.date) value = serialToDate(Number(value));
        else if (value && fmt?.percent) value = `${+(Number(value) * 100).toFixed(4)}%`;
      }
      const f = c[2].match(/<f[^>]*>([^<]*)<\/f>/)?.[1];
      if (f) sheet.formulas.push({ cell: ref, formula: `=${unxml(f)}`, value });
      while (sheet.rows.length <= row) sheet.rows.push([]);
      const r = sheet.rows[row]!;
      while (r.length <= col) r.push("");
      r[col] = value || (f ? "(not calculated yet)" : "");
    }
    return sheet;
  });
}

const MAX_ROWS = 2000;
export function xlsxText(sheets: SheetText[], only?: string): string {
  const pick = only ? sheets.filter((s) => s.name === only) : sheets;
  if (!pick.length) throw new Error(`No such sheet. Sheets: ${sheets.map((s) => s.name).join(", ")}`);
  return pick
    .map((s) => {
      const width = Math.max(0, ...s.rows.map((r) => r.length));
      const head = `## Sheet "${s.name}" (${s.rows.length} rows, ${width} columns: A–${width ? colName(width - 1) : "A"})`;
      const rows = s.rows.slice(0, MAX_ROWS).map((r, i) => `${i + 1}\t${r.map((c) => c.replace(/[\t\r\n]+/g, " ")).join("\t")}`);
      if (s.rows.length > MAX_ROWS) rows.push(`… ${s.rows.length - MAX_ROWS} more rows`);
      const f = s.formulas.slice(0, 200).map((x) => `${x.cell} ${x.formula}${x.value ? ` = ${x.value}` : ""}`);
      return [head, ...rows, ...(f.length ? ["", "Formulas:", ...f] : [])].join("\n");
    })
    .join("\n\n");
}

export function readPptx(buf: Uint8Array): Array<{ text: string; notes: string }> {
  const p = parts(buf, /^ppt\/(slides|notesSlides)\/[^/]+\.xml$|^ppt\/slides\/_rels\/[^/]+\.rels$/);
  const num = (s: string): number => Number(s.match(/(\d+)\.xml/)?.[1] ?? 0);
  const paras = (xml: string): string => [...xml.matchAll(/<a:p>[\s\S]*?<\/a:p>/g)].map((m) => texts(m[0], "a:t").trim()).filter(Boolean).join("\n");
  const slides = [...p.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => num(a) - num(b));
  if (!slides.length) throw new Error("Not a PowerPoint file, or it has no slides.");
  return slides.map((k) => {
    const rel = p.get(`ppt/slides/_rels/${path.posix.basename(k)}.rels`) ?? "";
    const note = rel.match(/notesSlides\/([^"]+\.xml)/)?.[1];
    return { text: paras(p.get(k)!), notes: note ? paras((p.get(`ppt/notesSlides/${note}`) ?? "").replace(/<p:sp>(?:(?!<\/p:sp>)[\s\S])*type="sldNum"[\s\S]*?<\/p:sp>/g, "")) : "" };
  });
}

/** Text of an office file, or null when it is not one. */
export function readOffice(file: string, part?: string): string | null {
  const ext = path.extname(file).toLowerCase();
  if (![".docx", ".xlsx", ".xlsm", ".pptx"].includes(ext)) return null;
  const buf = readFileSync(file);
  if (ext === ".docx") return readDocx(buf);
  if (ext === ".pptx") {
    return readPptx(buf).map((s, i) => `## Slide ${i + 1}\n${s.text}${s.notes ? `\n\nNotes: ${s.notes}` : ""}`).join("\n\n");
  }
  return xlsxText(readXlsx(buf), part);
}

// ── writing ─────────────────────────────────────────────────────────────

const FONT = "Malgun Gothic";

/** Size of a PNG or JPEG, to keep a picture's shape. */
export function imageSize(b: Buffer): { w: number; h: number; type: "png" | "jpg" } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), type: "png" };
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1]!;
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7), type: "jpg" };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

function localImage(href: string, base: string): { data: Buffer; w: number; h: number; type: "png" | "jpg" } | null {
  if (/^[a-z]{2,}:/i.test(href)) return null;
  const f = path.resolve(base, decodeURIComponent(href));
  if (!existsSync(f)) return null;
  const data = readFileSync(f);
  const s = imageSize(data);
  return s ? { data, ...s } : null;
}

const plainOf = (tokens: Token[] | undefined): string =>
  (tokens ?? []).map((k) => ("tokens" in k && k.tokens ? plainOf(k.tokens) : k.type === "br" ? "\n" : unxml(String((k as { text?: string }).text ?? "")))).join("");

type Run = { text: string; bold?: boolean; italics?: boolean; code?: boolean; strike?: boolean; href?: string; br?: boolean };
function runsOf(tokens: Token[] | undefined, style: Omit<Run, "text"> = {}): Run[] {
  return (tokens ?? []).flatMap((k): Run[] => {
    const x = k as Tokens.Generic;
    if (x.type === "br") return [{ text: "", br: true }];
    if (x.type === "codespan") return [{ ...style, text: unxml(x.text), code: true }];
    if (x.type === "image") return [{ ...style, text: x.text ? `[${unxml(x.text)}]` : "" }];
    const next = x.type === "strong" ? { ...style, bold: true } : x.type === "em" ? { ...style, italics: true } : x.type === "del" ? { ...style, strike: true } : x.type === "link" ? { ...style, href: String(x.href) } : style;
    return x.tokens ? runsOf(x.tokens, next) : [{ ...next, text: unxml(String(x.text ?? "")) }];
  });
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

/** `base`: folder that pictures in the text are relative to. */
export async function makeDocx(markdown: string, base: string): Promise<Buffer> {
  const text = (r: Run, extra: Partial<IRunOptions> = {}): TextRun =>
    new TextRun({ text: r.text, ...(r.br ? { break: 1 } : {}), bold: r.bold, italics: r.italics, strike: r.strike, ...(r.code ? { font: "Consolas" } : {}), ...extra });
  const inline = (tokens: Token[] | undefined, extra: Partial<IRunOptions> = {}) =>
    runsOf(tokens).map((r) => (r.href && /^https?:/.test(r.href) ? new ExternalHyperlink({ link: r.href, children: [text(r, { ...extra, style: "Hyperlink" })] }) : text(r, extra)));
  let lists = 0;
  const blocks = (tokens: Token[], level = 0, quote = false): Array<Paragraph | Table> =>
    tokens.flatMap((k): Array<Paragraph | Table> => {
      const x = k as Tokens.Generic;
      const frame = quote ? { indent: { left: 400 }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: "B8B8B8", space: 12 } } } : {};
      switch (x.type) {
        case "heading":
          return [new Paragraph({ heading: HEADINGS[Math.min(6, x.depth) - 1], children: inline(x.tokens) })];
        case "paragraph":
        case "text": {
          const image = x.tokens?.length === 1 && x.tokens[0]!.type === "image" ? localImage(String((x.tokens[0] as Tokens.Image).href), base) : null;
          if (image) {
            const w = Math.min(600, image.w);
            return [new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type: image.type, data: image.data, transformation: { width: w, height: Math.round((w * image.h) / image.w) } })] })];
          }
          return [new Paragraph({ ...frame, spacing: { after: 140, line: 300 }, children: inline(x.tokens ?? [x]) })];
        }
        case "list": {
          const ref = x.ordered ? { numbering: { reference: "numbers", instance: ++lists, level } } : { bullet: { level } };
          return (x.items as Tokens.ListItem[]).flatMap((it) => {
            const [first, ...rest] = it.tokens;
            const own = first && (first.type === "text" || first.type === "paragraph") ? first : undefined;
            const box = it.task ? [new TextRun(it.checked ? "☑ " : "☐ ")] : [];
            return [
              new Paragraph({ ...ref, spacing: { after: 60, line: 290 }, children: [...box, ...(own ? inline((own as Tokens.Text).tokens ?? [own]) : [])] }),
              ...blocks(own ? rest : it.tokens, Math.min(8, level + 1)),
            ];
          });
        }
        case "table": {
          const t = k as Tokens.Table;
          const cell = (c: Tokens.TableCell, i: number, head: boolean): TableCell =>
            new TableCell({
              margins: { top: 60, bottom: 60, left: 100, right: 100 },
              ...(head ? { shading: { fill: "EEF1F5" } } : {}),
              children: [new Paragraph({ alignment: t.align[i] === "right" ? AlignmentType.RIGHT : t.align[i] === "center" ? AlignmentType.CENTER : AlignmentType.LEFT, children: inline(c.tokens, head ? { bold: true } : {}) })],
            });
          return [
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows: [new TableRow({ tableHeader: true, children: t.header.map((c, i) => cell(c, i, true)) }), ...t.rows.map((r) => new TableRow({ children: r.map((c, i) => cell(c, i, false)) }))],
            }),
            new Paragraph({ text: "", spacing: { after: 80 } }),
          ];
        }
        case "code":
          return String(x.text).split("\n").map((line) => new Paragraph({ shading: { fill: "F4F4F4" }, children: [new TextRun({ text: line, font: "Consolas", size: 19 })] }));
        case "blockquote":
          return blocks(x.tokens ?? [], level, true);
        case "hr":
          return [new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "C8C8C8", space: 1 } } })];
        default:
          return [];
      }
    });
  const doc = new Document({
    styles: {
      default: {
        document: { run: { font: FONT, size: 21 } },
        heading1: { run: { font: FONT, size: 36, bold: true, color: "1F2937" }, paragraph: { spacing: { before: 280, after: 160 } } },
        heading2: { run: { font: FONT, size: 28, bold: true, color: "1F2937" }, paragraph: { spacing: { before: 260, after: 120 } } },
        heading3: { run: { font: FONT, size: 24, bold: true, color: "374151" }, paragraph: { spacing: { before: 200, after: 100 } } },
      },
    },
    numbering: {
      config: [{ reference: "numbers", levels: Array.from({ length: 9 }, (_, level) => ({ level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START, style: { paragraph: { indent: { left: 500 * (level + 1), hanging: 360 } } } })) }],
    },
    sections: [{ children: blocks(marked.lexer(markdown)) }],
  });
  return Packer.toBuffer(doc);
}

export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\ufeff/, "");
  const first = s.split("\n", 1)[0]!;
  const sep = first.includes("\t") && !first.includes(",") ? "\t" : first.includes(";") && !first.includes(",") ? ";" : ",";
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { rows.at(-1)!.push(cell); cell = ""; }
    else if (c === "\n") { rows.at(-1)!.push(cell.replace(/\r$/, "")); cell = ""; rows.push([]); }
    else cell += c;
  }
  rows.at(-1)!.push(cell);
  while (rows.length && rows.at(-1)!.every((c) => !c)) rows.pop();
  return rows;
}

const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
const dateSerial = (s: string): number => Date.parse(`${s}T00:00:00Z`) / 86_400_000 + 25569;
/** Rough width of a text in Excel's units; Hangul and Han are twice as wide. */
const widthOf = (s: string): number => [...s].reduce((n, c) => n + (c > "\u2e80" ? 2 : 1), 0);

export function makeXlsx(sheets: Array<{ name: string; rows: string[][] }>): Buffer {
  const used = new Set<string>();
  const names = sheets.map((s, i) => {
    const base = s.name.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 28) || `Sheet${i + 1}`;
    let n = base;
    for (let k = 2; used.has(n.toLowerCase()); k++) n = `${base} ${k}`;
    used.add(n.toLowerCase());
    return n;
  });
  // Styles: 0 plain, 1 header, 2 date, 3 percent, 4 thousands, 5 thousands with decimals.
  const valueOf = evaluator(sheets.map((s, i) => ({ name: names[i]!, rows: s.rows })));
  const cell = (v: string, r: number, c: number, sheet: number): string => {
    const ref = `${colName(c)}${r + 1}`;
    if (v === "") return "";
    if (r === 0 && !v.startsWith("=")) return `<c r="${ref}" s="1" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    if (v.startsWith("=") && v.length > 1) {
      const known = valueOf(sheet, r, c);
      return `<c r="${ref}"${typeof known === "string" ? ' t="str"' : ""}><f>${xml(v.slice(1))}</f>${known === null ? "" : `<v>${xml(String(known))}</v>`}</c>`;
    }
    const n = v.trim();
    if (/^\d{4}-(0\d|1[0-2])-([0-2]\d|3[01])$/.test(n) && !Number.isNaN(dateSerial(n))) return `<c r="${ref}" s="2"><v>${dateSerial(n)}</v></c>`;
    if (/^-?\d+(\.\d+)?%$/.test(n)) return `<c r="${ref}" s="3"><v>${Number(n.slice(0, -1)) / 100}</v></c>`;
    // 007 and 16-digit numbers are identifiers, not amounts.
    const num = n.replace(/^(-?\d{1,3})((?:,\d{3})+)(\.\d+)?$/, (m) => m.replace(/,/g, ""));
    if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(num)) return `<c r="${ref}"${n.includes(",") ? ` s="${num.includes(".") ? 5 : 4}"` : ""}><v>${num}</v></c>`;
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  };
  const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const files: Record<string, Uint8Array> = {};
  const put = (name: string, body: string): void => void (files[name] = strToU8(head + body));
  sheets.forEach((s, i) => {
    const cols = Math.max(1, ...s.rows.map((r) => r.length));
    const widths = Array.from({ length: cols }, (_, c) => Math.min(60, Math.max(8, ...s.rows.slice(0, 500).map((r) => widthOf((r[c] ?? "").startsWith("=") ? "" : (r[c] ?? "")) + 2))));
    put(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<worksheet ${NS}><sheetViews><sheetView workbookViewId="0"${i === 0 ? ' tabSelected="1"' : ""}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${s.rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => cell(v, y, x, i)).join("")}</row>`).join("")}</sheetData></worksheet>`
    );
  });
  put("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`);
  put("_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  put("xl/workbook.xml", `<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`);
  put("xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  put("xl/styles.xml", `<styleSheet ${NS}><fonts count="2"><font><sz val="11"/><name val="${FONT}"/></font><font><b/><sz val="11"/><name val="${FONT}"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF1F5"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`);
  return Buffer.from(zipSync(files));
}

/** One slide per `---`; its first heading is the title. */
export function splitSlides(markdown: string): string[] {
  const out: string[] = [""];
  let fence = false;
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && /^\s*(-{3,}|\*{3,})\s*$/.test(line)) out.push("");
    else out[out.length - 1] += `${line}\n`;
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

export async function makePptx(markdown: string, base: string): Promise<Buffer> {
  // Bundlers disagree about this package's default export.
  const Ctor = ((PptxGenJS as unknown as { default?: typeof PptxGenJS }).default ?? PptxGenJS) as typeof PptxGenJS;
  const deck = new Ctor();
  deck.layout = "LAYOUT_WIDE"; // 13.33 x 7.5 in
  deck.theme = { headFontFace: FONT, bodyFontFace: FONT };
  const slides = splitSlides(markdown);
  slides.forEach((src, index) => {
    const slide = deck.addSlide();
    const tokens = marked.lexer(src).filter((k) => k.type !== "space");
    const titleAt = tokens.findIndex((k) => k.type === "heading");
    const title = titleAt >= 0 ? plainOf((tokens[titleAt] as Tokens.Heading).tokens) : "";
    const body = tokens.filter((_, i) => i !== titleAt);
    const cover = index === 0 && slides.length > 1 && body.every((k) => k.type === "paragraph" || k.type === "heading");
    if (cover) {
      slide.background = { color: "1F2937" };
      slide.addText(title, { x: 0.9, y: 2.3, w: 11.5, h: 1.6, fontSize: 40, bold: true, color: "FFFFFF", fontFace: FONT, valign: "bottom" });
      slide.addText(body.map((k) => plainOf((k as Tokens.Paragraph).tokens)).join("\n"), { x: 0.9, y: 4.1, w: 11.5, h: 1.6, fontSize: 18, color: "D1D5DB", fontFace: FONT, valign: "top" });
      return;
    }
    if (title) slide.addText(title, { x: 0.6, y: 0.35, w: 12.1, h: 0.9, fontSize: 28, bold: true, color: "1F2937", fontFace: FONT, valign: "middle" });
    let y = title ? 1.4 : 0.6;
    const flow: Array<{ text: string; options: PptxGenJS.TextPropsOptions }> = [];
    const lines = (tokensIn: Token[], level: number): void => {
      for (const k of tokensIn) {
        const x = k as Tokens.Generic;
        if (x.type === "list") {
          for (const it of x.items as Tokens.ListItem[]) {
            const own = it.tokens.filter((c) => c.type !== "list");
            flow.push({ text: plainOf(own), options: { bullet: x.ordered ? { type: "number" } : true, indentLevel: level, breakLine: true, paraSpaceAfter: 6 } });
            lines(it.tokens.filter((c) => c.type === "list"), level + 1);
          }
        } else if (x.type === "heading") flow.push({ text: plainOf(x.tokens), options: { bold: true, breakLine: true, paraSpaceAfter: 4 } });
        else if (x.type === "code") flow.push({ text: String(x.text), options: { fontFace: "Consolas", breakLine: true } });
        else if (x.type === "blockquote") lines(x.tokens ?? [], level);
        else if (x.type === "paragraph" || x.type === "text") flow.push({ text: plainOf(x.tokens ?? [x]), options: { breakLine: true, paraSpaceAfter: 6 } });
      }
    };
    const tables = body.filter((k): k is Tokens.Table => k.type === "table");
    const images = body.flatMap((k) => (k.type === "paragraph" && (k as Tokens.Paragraph).tokens.length === 1 && (k as Tokens.Paragraph).tokens[0]!.type === "image" ? [k] : []));
    lines(body.filter((k) => k.type !== "table" && !images.includes(k)), 0);
    const pictures = images.flatMap((k) => localImage(String(((k as Tokens.Paragraph).tokens[0] as Tokens.Image).href), base) ?? []);
    const side = pictures.length > 0 && flow.length > 0;
    if (flow.length) {
      const chars = flow.reduce((n, f) => n + Math.ceil(widthOf(f.text) / (side ? 44 : 92)), 0);
      const size = chars > 16 ? 14 : chars > 10 ? 16 : 20;
      const h = tables.length ? Math.min(3, chars * (size / 72) * 1.5 + 0.3) : 7.1 - y;
      slide.addText(flow, { x: 0.6, y, w: side ? 6 : 12.1, h, fontSize: size, color: "374151", fontFace: FONT, valign: "top", fit: "shrink" });
      if (tables.length) y += h + 0.1;
    }
    for (const t of tables) {
      const cell = (c: Tokens.TableCell, head: boolean): PptxGenJS.TableCell => ({ text: plainOf(c.tokens), options: { bold: head, ...(head ? { fill: { color: "EEF1F5" } } : {}) } });
      const size = t.rows.length > 10 ? 11 : 14;
      slide.addTable([t.header.map((c) => cell(c, true)), ...t.rows.map((r) => r.map((c) => cell(c, false)))], { x: 0.6, y, w: 12.1, fontSize: size, fontFace: FONT, color: "374151", border: { type: "solid", color: "D1D5DB", pt: 0.75 } });
      y += (t.rows.length + 1) * (size / 72) * 1.9 + 0.2;
    }
    pictures.forEach((p, i) => {
      const boxW = (side ? 5.8 : 12.1) / pictures.length;
      const boxH = 7.1 - y;
      const k = Math.min((boxW - 0.1) / p.w, boxH / p.h);
      slide.addImage({ data: `image/${p.type === "jpg" ? "jpeg" : "png"};base64,${p.data.toString("base64")}`, x: (side ? 6.9 : 0.6) + i * boxW + (boxW - p.w * k) / 2, y: y + (boxH - p.h * k) / 2, w: p.w * k, h: p.h * k });
    });
  });
  return (await deck.write({ outputType: "nodebuffer" })) as Buffer;
}

const DOC_CSS = `body{font:15px/1.65 "${FONT}","Apple SD Gothic Neo",sans-serif;color:#1f2937;margin:0;padding:0}h1{font-size:26px}h2{font-size:20px;margin-top:1.6em}h3{font-size:17px}table{border-collapse:collapse;width:100%;margin:1em 0}th,td{border:1px solid #d1d5db;padding:6px 9px;text-align:left;vertical-align:top}th{background:#eef1f5}pre,code{font-family:Consolas,monospace;background:#f4f4f4}pre{padding:10px;white-space:pre-wrap}blockquote{border-left:3px solid #c8c8c8;margin-left:0;padding-left:14px;color:#4b5563}img{max-width:100%}.slide{border:1px solid #d1d5db;border-radius:6px;padding:28px 34px;margin:0 0 22px;min-height:300px;white-space:pre-wrap}`;
const page = (body: string): string => `<!doctype html><meta charset="utf-8"><style>${DOC_CSS}</style>${body}`;
export const markdownHtml = (markdown: string): string => page(marked.parse(markdown, { async: false }));
/** Contents of a Word or PowerPoint file as a simple page, to look at. */
export function officeHtml(file: string): string | null {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".docx") return markdownHtml(xml(readDocx(readFileSync(file))));
  if (ext === ".pptx") return page(`<style>@page { size: 13.33in 7.5in; } .slide { break-after: page; }</style>${readPptx(readFileSync(file)).map((s) => `<div class="slide">${xml(s.text)}</div>`).join("")}`);
  return null;
}
