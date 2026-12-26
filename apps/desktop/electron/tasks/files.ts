/**
 * Files of a task: what the user attached, what the AI delivered (with older
 * versions), and the document tools. An AI names the paths, so every one is
 * checked against the folders the task may use.
 */
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { OutputVersion, Task, TaskAttachment } from "../../src/shared/task-core";
import { makeDocx, makePptx, makeXlsx, markdownHtml, parseCsv, readOffice } from "../doc-tools";
import type { DocWindow } from "../doc-window";
import type { ToolResult } from "./tools";

const MAX_ATTACH = 100 * 1024 * 1024;
const MAX_KEEP = 30 * 1024 * 1024;
const MAX_TEXT = 60_000;
const TEXT_RE = /\.(md|markdown|txt|csv|tsv|json|html?|xml|ya?ml|log|rtf)$/i;

export const safeName = (s: string): string => s.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").trim();

export const inside = (base: string, file: string): boolean => {
  try {
    const rel = path.relative(realpathSync(base), realpathSync(file));
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
};

export type IncomingFile = { path: string } | { name: string; data: Uint8Array };

type Deps = { filesDir: () => string; docs: DocWindow };

export function createTaskFiles(deps: Deps) {
  /** Files an AI made with doc_make in this run: it may replace those. */
  const made = new Set<string>();

  const rootDir = (t: Task): string => path.join(deps.filesDir(), t.rootId);
  /** Folders an AI's file names may point into. */
  const bases = (root: Task, t: Task): string[] => [
    ...new Set([rootDir(t), t.cwd, t.projectDir, ...(root.attachments ?? []).map((a) => path.dirname(a.path)), ...(t.worktree ? [t.worktree.path] : [])]),
  ];

  function find(root: Task, t: Task, raw: string, taskDir: string): string | null {
    const candidates = path.isAbsolute(raw) ? [raw] : [t.cwd, taskDir, t.projectDir].map((b) => path.join(b, raw));
    return candidates.find((f) => existsSync(f) && bases(root, t).some((b) => inside(b, f))) ?? null;
  }

  /** Copies, so that the task keeps what it was given even when the original changes. */
  /** Takes back copies that belong to nothing: what they were sent with was refused. */
  function detach(list: TaskAttachment[]): void {
    for (const f of list) try { rmSync(f.path, { force: true }); } catch { /* never came to be: its name is too long */ }
    for (const dir of new Set(list.map((f) => path.dirname(f.path)))) try { rmdirSync(dir); } catch { /* others lie there */ }
  }

  function attach(files: IncomingFile[], into?: string): TaskAttachment[] | { error: string } {
    if (!files.length) return [];
    const dir = into ?? path.join(deps.filesDir(), "input", randomUUID());
    const out: TaskAttachment[] = [];
    mkdirSync(dir, { recursive: true });
    /** All or nothing: what is refused must not lie where a task could read it. */
    const undo = (): void => {
      detach(out);
      try { rmdirSync(dir); } catch { /* holds what was given before, or is gone */ }
    };
    for (const f of files.slice(0, 30)) {
      const from = "path" in f ? f.path : "";
      const size = from ? (existsSync(from) && statSync(from).isFile() ? statSync(from).size : -1) : (f as { data: Uint8Array }).data.byteLength;
      if (size < 0 || size > MAX_ATTACH) {
        undo();
        return { error: size < 0 ? "attachment_missing" : "attachment_too_big" };
      }
      const name = safeName(path.basename("path" in f ? f.path : f.name)) || "file";
      const ext = path.extname(name);
      let target = path.join(dir, name);
      for (let n = 2; existsSync(target); n++) target = path.join(dir, `${path.basename(name, ext)} (${n})${ext}`);
      // Named before it is written: half a copy is removed, too.
      out.push({ name: path.basename(target), path: target, size });
      try {
        if ("path" in f) copyFileSync(f.path, target);
        else writeFileSync(target, f.data);
      } catch {
        undo();
        return { error: "attachment_unreadable" };
      }
    }
    return out;
  }

  async function keepOutputs(root: Task, files: string[], n: number): Promise<OutputVersion["files"]> {
    const out: OutputVersion["files"] = [];
    const before = root.versions?.at(-1)?.files ?? [];
    const taskDir = path.join(rootDir(root), "lead");
    for (const raw of files.slice(0, 40)) {
      if (/^https?:/i.test(raw)) continue;
      const file = find(root, root, raw, taskDir);
      if (!file || !statSync(file).isFile() || out.some((o) => o.path === file)) continue;
      const size = statSync(file).size;
      if (size > MAX_KEEP) {
        out.push({ name: path.basename(file), path: file, size, hash: `${size}:${statSync(file).mtimeMs}` });
        continue;
      }
      const hash = createHash("sha1").update(await readFile(file)).digest("hex");
      const same = before.find((b) => b.path === file && b.hash === hash && b.kept && existsSync(b.kept));
      let kept = same?.kept;
      if (!kept) {
        const dir = path.join(rootDir(root), "versions", `v${n}`);
        mkdirSync(dir, { recursive: true });
        kept = path.join(dir, `${out.length + 1}-${safeName(path.basename(file))}`);
        copyFileSync(file, kept);
      }
      out.push({ name: path.basename(file), path: file, size, hash, kept });
    }
    return out;
  }

  async function textOf(file: string, part?: string): Promise<string> {
    const office = readOffice(file, part);
    if (office !== null) return office;
    if (/\.pdf$/i.test(file)) return deps.docs.pdfText(file);
    const buf = readFileSync(file);
    if (!TEXT_RE.test(file) && buf.subarray(0, 4096).includes(0)) throw new Error("This file has no text Drift can read.");
    return buf.toString("utf8");
  }

  /** Text of one kept version of an output, for comparing. */
  async function versionText(root: Task, n: number, name: string): Promise<string | null> {
    const f = root.versions?.find((v) => v.n === n)?.files.find((x) => x.name === name);
    if (!f?.kept || !existsSync(f.kept)) return null;
    return (await textOf(f.kept)).slice(0, 400_000);
  }

  async function tool(root: Task, t: Task, taskDir: string, name: string, args: unknown, mayWrite: (what: string) => Promise<boolean>, still: () => boolean = () => true): Promise<ToolResult> {
    const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
    const where = `Allowed: this task's folder ${t.cwd} and its attachments.`;
    try {
      if (name === "doc_read" || name === "doc_view") {
        const file = find(root, t, String(a.path ?? ""), taskDir);
        if (!file || !statSync(file).isFile()) return { error: `No such file here: ${String(a.path)}. ${where}` };
        if (name === "doc_read") {
          const text = await textOf(file, typeof a.part === "string" && a.part ? a.part : undefined);
          return { text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… cut off after ${MAX_TEXT} of ${text.length} characters` : text || "(empty)" };
        }
        const p = await deps.docs.picture(file, Number(a.page) || 1);
        if (!p) return { error: "Only PDF, HTML, Word and PowerPoint files can be shown." };
        return { text: `Page ${Math.min(Number(a.page) || 1, p.pages)} of ${p.pages}`, image: { data: p.data, mimeType: p.mimeType } };
      }
      const from = (Array.isArray(a.from) ? a.from : [a.from]).map(String).filter(Boolean);
      const sources = from.map((f) => find(root, t, f, taskDir));
      const missing = from.find((_, i) => !sources[i]);
      if (!from.length || missing) return { error: `No such draft: ${missing ?? "(none given)"}. ${where}` };
      const rawTo = String(a.to ?? "");
      const to = path.resolve(t.cwd, rawTo);
      const ext = path.extname(to).toLowerCase();
      if (![".docx", ".pdf", ".pptx", ".xlsx"].includes(ext)) return { error: "`to` must end in .docx, .pdf, .pptx or .xlsx." };
      const dir = path.dirname(to);
      if (!existsSync(dir)) return { error: `The folder ${dir} does not exist.` };
      // Not next to an attachment: the user would never find it there.
      const homes = [t.cwd, t.projectDir, ...(t.worktree ? [t.worktree.path] : [])];
      if (!homes.some((b) => realpathSync(b) === realpathSync(dir) || inside(b, dir))) return { error: `Results belong in ${t.cwd}. Give \`to\` as a file name there.` };
      if (existsSync(to) && !made.has(to) && statSync(to).mtimeMs < (root.startedAt ?? root.createdAt)) {
        return { error: `${path.basename(to)} was there before this task: the user's own file. Choose another name.` };
      }
      if (!(await mayWrite(to))) return { error: "The user did not allow this file. Ask what they want instead." };
      const src = sources[0]!;
      const text = readFileSync(src, "utf8");
      const isHtml = /\.html?$/i.test(src);
      let out: Buffer;
      if (ext === ".xlsx") out = makeXlsx(sources.map((s) => ({ name: path.basename(s!, path.extname(s!)), rows: parseCsv(readFileSync(s!, "utf8")) })));
      else if (ext === ".pdf") out = isHtml ? await deps.docs.pdfFromHtmlFile(src) : await deps.docs.pdfFromHtml(markdownHtml(text), path.dirname(src));
      else if (isHtml) return { error: "Word and PowerPoint files are made from Markdown." };
      else out = ext === ".docx" ? await makeDocx(text, path.dirname(src)) : await makePptx(text, path.dirname(src));
      // Making it took a while: the user may have stopped the task.
      if (!still()) return { error: "The user stopped this task. Nothing was saved. End your turn." };
      writeFileSync(to, out);
      made.add(to);
      return { text: `Saved ${to} (${Math.ceil(out.length / 1024)} KB).` };
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      return { error: /EBUSY|EPERM/.test(why) ? `The file is open in another program: ${why}` : why };
    }
  }

  return { attach, detach, keepOutputs, find, versionText, tool };
}
