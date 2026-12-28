import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildMatcher,
  isExcluded,
  isNoisy,
  rankNames,
  searchFiles,
  searchText,
  snippet,
} from "../electron/file-search";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(path.join(os.tmpdir(), "drift-search-"));
  dirs.push(d);
  return d;
}
function put(root: string, rel: string, body: string | Buffer): void {
  const f = path.join(root, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, body);
}

describe("buildMatcher", () => {
  it("escapes plain text and honors case", () => {
    const m = buildMatcher("a.b", {});
    if ("error" in m) throw new Error(m.error);
    expect(m.re.test("xA.B")).toBe(true);
    expect(m.re.test("axb")).toBe(false);
    const c = buildMatcher("Ab", { caseSensitive: true });
    if ("error" in c) throw new Error(c.error);
    expect(c.re.test("ab")).toBe(false);
  });
  it("rejects a broken or empty-matching regex", () => {
    expect(buildMatcher("(", { regex: true })).toEqual({ error: "Invalid pattern" });
    expect(buildMatcher("a*", { regex: true })).toEqual({ error: "Pattern matches everything" });
  });
});

describe("whole word and noisy files", () => {
  it("matches whole words only", () => {
    const m = buildMatcher("dri", { wholeWord: true });
    if ("error" in m) throw new Error(m.error);
    expect(m.re.test("a dri b")).toBe(true);
    expect(m.re.test("driver")).toBe(false);
    const r = buildMatcher("a|b", { regex: true, wholeWord: true });
    if ("error" in r) throw new Error(r.error);
    expect(r.re.test("ab")).toBe(false);
    expect(r.re.test("x b y")).toBe(true);
  });
  it("flags lockfiles, minified bundles and maps", () => {
    expect(isNoisy("pnpm-lock.yaml")).toBe(true);
    expect(isNoisy("apps/x/package-lock.json")).toBe(true);
    expect(isNoisy("dist/app.min.js")).toBe(true);
    expect(isNoisy("a/b.js.map")).toBe(true);
    expect(isNoisy("package.json")).toBe(false);
  });
});

describe("isExcluded", () => {
  it("skips .git only; env files are searchable", () => {
    expect(isExcluded(".env")).toBe(false);
    expect(isExcluded("apps/x/.env.local")).toBe(false);
    expect(isExcluded("src/environment.ts")).toBe(false);
    expect(isExcluded(".git/config")).toBe(true);
  });
});

describe("snippet / searchText", () => {
  it("points at the match inside the trimmed text", () => {
    const s = snippet("    const foo = 1", 10, 3);
    expect(s.text.slice(s.at, s.at + s.len)).toBe("foo");
    expect(s.column).toBe(11);
  });
  it("keeps the match visible on a long line", () => {
    const line = "x".repeat(300) + "NEEDLE" + "y".repeat(300);
    const s = snippet(line, 300, 6);
    expect(s.text.slice(s.at, s.at + s.len)).toBe("NEEDLE");
  });
  it("numbers lines from 1", () => {
    const m = buildMatcher("two", {});
    if ("error" in m) throw new Error();
    const hits = searchText("a.txt", "one\r\ntwo\nthree two", m.re);
    expect(hits.map((h) => [h.line, h.column])).toEqual([
      [2, 1],
      [3, 7],
    ]);
  });
});

describe("rankNames", () => {
  it("puts basename matches before directory matches", () => {
    expect(rankNames(["src/util/readme.md", "util/a.ts", "docs/util.md"], /util/i)).toEqual([
      "docs/util.md",
      "util/a.ts",
      "src/util/readme.md",
    ]);
  });
});

describe("searchFiles", () => {
  it("finds text in a plain folder, skipping vendor dirs and binaries", async () => {
    const root = tmp();
    put(root, "a.ts", "hello\nneedle here\n");
    put(root, "sub/b.ts", "needle again");
    put(root, "node_modules/x/c.js", "needle");
    put(root, "bin.dat", Buffer.from([0, 1, 2, 110, 101, 101, 100, 108, 101]));
    const res = await searchFiles({ root, query: "needle", mode: "content" });
    if ("error" in res) throw new Error(res.error);
    expect(res.hits.map((h) => `${h.path}:${h.line}`)).toEqual(["a.ts:2", "sub/b.ts:1"]);
    expect(res.truncated).toBe(false);
  });

  it("honors .gitignore inside a repo", async () => {
    const root = tmp();
    execFileSync("git", ["init", "-q"], { cwd: root });
    put(root, ".gitignore", "ignored.txt\n");
    put(root, "kept.txt", "needle");
    put(root, "ignored.txt", "needle");
    const res = await searchFiles({ root, query: "needle", mode: "content" });
    if ("error" in res) throw new Error(res.error);
    expect(res.hits.map((h) => h.path)).toEqual(["kept.txt"]);
  });

  it("skips lockfiles in text search but still finds them by name", async () => {
    const root = tmp();
    put(root, "pnpm-lock.yaml", "needle");
    put(root, "a.ts", "needle");
    const text = await searchFiles({ root, query: "needle", mode: "content" });
    if ("error" in text) throw new Error(text.error);
    expect(text.hits.map((h) => h.path)).toEqual(["a.ts"]);
    const name = await searchFiles({ root, query: "lock", mode: "name" });
    if ("error" in name) throw new Error(name.error);
    expect(name.hits.map((h) => h.path)).toEqual(["pnpm-lock.yaml"]);
  });

  it("reports bad input", async () => {
    expect(await searchFiles({ root: "rel", query: "x", mode: "content" })).toEqual({ error: "Folder is required" });
    const root = tmp();
    expect(await searchFiles({ root, query: "(", mode: "content", regex: true })).toEqual({ error: "Invalid pattern" });
    expect(await searchFiles({ root, query: "  ", mode: "content" })).toEqual({ hits: [], truncated: false });
  });
});
