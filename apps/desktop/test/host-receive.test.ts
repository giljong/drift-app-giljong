import { hostProjects } from "../electron/host/projects";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { syncGit, importBundle, makeBundle, receiveBundle, resultRef } from "../electron/hosts/git-carry";
import { applyPack, compare } from "../electron/hosts/apply";
import { hashFile, listFolder, unpack, writePack, type PackHead } from "../electron/hosts/pack";

const tmp = (name: string): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), `drift-${name}-`)));
const put = (root: string, files: Record<string, string>): void => { for (const [f, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); writeFileSync(path.join(root, f), text); } };
const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args], { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
/** All of a folder: names and contents, a link as where it leads. */
const all = (root: string): Record<string, string> => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter((d) => !d.isDirectory()).map((d) => { const f = path.join(d.parentPath, d.name); return [path.relative(root, f), d.isFile() ? createHash("sha1").update(readFileSync(f)).digest("hex") : "link"]; }));
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
/** A pack as a host that means harm would write it. */
function pack(entries: Array<[string, string]>, change: (h: PackHead) => void = () => undefined, tail = ""): string {
  const head: PackHead = { drift: "pack", files: entries.map(([p, text]) => ({ path: p, size: Buffer.byteLength(text), sha: sha(text) })) };
  change(head);
  const file = path.join(tmp("pack"), "in");
  writeFileSync(file, `${JSON.stringify(head)}\n${entries.map(([, t]) => t).join("")}${tail}`);
  return file;
}

it.each([
  ["../out.txt", "name_outside"], ["a/../../out.txt", "name_outside"], ["/etc/x", "name_outside"], ["C:\\x", "name_characters"], ["a\\..\\b", "name_characters"], ["a.txt:hidden", "name_characters"],
  ["a\nb", "name_characters"], ["NUL", "name_reserved"], ["dir/com1.txt", "name_reserved"], ["a.", "name_ending"], ["a /b", "name_ending"], ["a//b", "name_empty"],
  [".git/config", "name_git"], [".git/hooks/pre-commit", "name_git"], ["sub/.GIT/config", "name_git"], ["git~1/config", "name_git"], [".git./config", "name_git"], [".g\u200cit/config", "name_git"], [".git", "name_git"],
] as const)("받은 묶음에 %j이 하나라도 있으면 전체를 거절한다", (name, error) => {
  const to = path.join(tmp("to"), "in");
  expect(unpack(pack([["good.txt", "ok"], [name, "x"]]), to)).toEqual({ error, name });
  expect(existsSync(to)).toBe(false);
});

it("대소문자나 폴더·파일이 겹치는 이름, 거짓 크기, 바뀐 내용, 상한을 넘은 묶음은 남기지 않고 거절한다", () => {
  const to = path.join(tmp("to"), "in");
  const limits = { file: 10, all: 15, count: 3 };
  const cases: Array<[string, string]> = [
    [pack([["Read.md", "a"], ["read.MD", "b"]]), "name_collision"],
    [pack([["a", "a"], ["a/b", "b"]]), "name_collision"],
    [pack([["caf\u00e9", "a"], ["cafe\u0301", "b"]]), "name_collision"],
    [pack([["a", "aaaa"]], (h) => { h.files[0]!.size = 9; }), "damaged"],
    [pack([["a", "aaaa"]], (h) => { h.files[0]!.size = 2; }), "damaged"],
    [pack([["a", "aaaa"]], (h) => { h.files[0]!.sha = sha("b"); }), "damaged"],
    [pack([["a", "aaaa"]], undefined, "more"), "damaged"],
    [pack([["a", "x".repeat(11)]]), "file_too_big"],
    [pack([["a", "x".repeat(8)], ["b", "x".repeat(8)]]), "all_too_big"],
    [pack([["a", ""], ["b", ""], ["c", ""], ["d", ""]]), "too_many"],
    [pack([], (h) => { h.gone = ["../x"]; }), "name_outside"],
  ];
  for (const [file, error] of cases) {
    expect(unpack(file, to, limits)).toMatchObject({ error });
    expect(existsSync(to)).toBe(false);
  }
});

it("Git이 없는 폴더는 비밀과 링크를 빼고 보내며, 받을 때 양쪽이 고친 파일은 덮어쓰지 않는다", () => {
  const pc = tmp("pc");
  put(pc, { "plan.md": "one", "both.md": "one", "gone.md": "one", "sub/a.txt": "one", ".env": "SECRET=1", ".env.example": "X=", "node_modules/x/i.js": "x" });
  symlinkSync(tmp("outside"), path.join(pc, "link"), "junction");
  const listed = listFolder(pc);
  expect(listed.files.map((f) => f.path)).toEqual([".env.example", "both.md", "gone.md", "plan.md", "sub/a.txt"]);
  expect([listed.secrets, listed.odd]).toEqual([[".env"], ["link"]]);
  const sent = path.join(tmp("sent"), "p");
  const base = Object.fromEntries(writePack(pc, listed.files, sent).files.map((f) => [f.path, f.sha]));

  const host = path.join(tmp("host"), "p");
  expect(unpack(sent, host)).toMatchObject({ ok: true });
  put(host, { "plan.md": "host", "both.md": "host", "new.md": "host", "package.json": "{}" });
  put(pc, { "both.md": "mine" });
  const back = path.join(tmp("back"), "p");
  writePack(host, ["plan.md", "both.md", "new.md", "package.json", "sub/a.txt"].map((p) => ({ path: p })), back, ["gone.md"]);
  const staged = path.join(tmp("staged"), "p");
  const r = unpack(back, staged);
  if (!("ok" in r)) throw new Error("refused");
  expect(compare(pc, r.head, base)).toEqual({ files: [
    { path: "plan.md", stand: "changed" }, { path: "both.md", stand: "both" }, { path: "new.md", stand: "new" }, { path: "package.json", stand: "new", influence: true }, { path: "sub/a.txt", stand: "same" },
  ], gone: ["gone.md"] });
  const keep = path.join(tmp("keep"), "k");
  expect(applyPack(pc, staged, r.head, base, { only: ["plan.md", "both.md", "new.md", "sub/a.txt"], host: "사무실: 1", keep })).toMatchObject({ ok: true, written: ["plan.md", "new.md"], beside: [{ path: "both.md", as: "both (사무실 1).md" }] });
  expect(["plan.md", "both.md", "both (사무실 1).md", "new.md", "gone.md"].map((f) => readFileSync(path.join(pc, f), "utf8"))).toEqual(["host", "mine", "host", "host", "one"]);
  expect(readFileSync(path.join(keep, "plan.md"), "utf8")).toBe("one");
  expect(existsSync(path.join(pc, "package.json"))).toBe(false);
});

it("수신 임시 파일과 같은 이름의 기존 파일을 지우지 않는다", () => {
  const pc = tmp("pc"), staged = path.join(tmp("st"), "p");
  put(pc, { "plan.md.drift-in": "mine" });
  const r = unpack(pack([["plan.md", "host"]]), staged);
  if (!("ok" in r)) throw new Error("refused");
  expect(applyPack(pc, staged, r.head, {}, { only: ["plan.md"], host: "lab", keep: tmp("keep") })).toMatchObject({ ok: true });
  expect(readFileSync(path.join(pc, "plan.md.drift-in"), "utf8")).toBe("mine");
});

it("충돌 사본 이름은 뒤에 받을 파일과 폴더까지 피한다", () => {
  const pc = tmp("pc"), staged = path.join(tmp("st"), "p");
  put(pc, { "plan.md": "mine" });
  const files: Array<[string, string]> = [["plan.md", "host"], ["plan (lab).md", "other"], ["plan (LAB 2).md/a", "child"]];
  const r = unpack(pack(files), staged);
  if (!("ok" in r)) throw new Error("refused");
  const result = applyPack(pc, staged, r.head, {}, { only: files.map(([name]) => name), host: "lab", keep: tmp("keep") });
  expect(result).toMatchObject({ ok: true, beside: [{ path: "plan.md", as: "plan (lab 3).md" }] });
  expect(["plan.md", "plan (lab 3).md", "plan (lab).md", "plan (LAB 2).md/a"].map((n) => readFileSync(path.join(pc, n), "utf8"))).toEqual(["mine", "host", "other", "child"]);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("쓸 곳이 링크로 바뀌었거나 쓰기에 실패하면 앞서 쓴 파일까지 되돌린다", () => {
  const [pc, out] = [tmp("pc"), tmp("out")];
  put(pc, { "a.txt": "old" });
  symlinkSync(out, path.join(pc, "sub"));
  const files: Array<[string, string]> = [["a.txt", "new"], ["sub/b.txt", "x"]];
  const staged = path.join(tmp("st"), "p");
  const r = unpack(pack(files), staged);
  if (!("ok" in r)) throw new Error("refused");
  const base = { "a.txt": sha("old") };
  const o = { only: files.map(([f]) => f), host: "h", keep: path.join(tmp("keep"), "k") };
  const before = all(pc);
  expect(applyPack(pc, staged, r.head, base, o)).toEqual({ error: "outside", name: "sub/b.txt" });
  expect([all(pc), all(out)]).toEqual([before, {}]);

  rmSync(path.join(pc, "sub"));
  mkdirSync(path.join(pc, "sub"));
  // Read-only after the first file: the second cannot be written.
  chmodSync(path.join(pc, "sub"), 0o500);
  expect(applyPack(pc, staged, r.head, base, o)).toEqual({ error: "write_failed" });
  chmodSync(path.join(pc, "sub"), 0o700);
  expect(all(pc)).toEqual({ "a.txt": before["a.txt"] });
});

/** A project here, its copy on a host, and the way back. */
async function project() {
  const pc = tmp("pc");
  git(pc, "init", "-q", "-b", "main");
  put(pc, { "a.txt": "one\n", ".gitignore": ".env\n" });
  git(pc, "add", "-A"); git(pc, "commit", "-qm", "one");
  put(pc, { "a.txt": "two\n", ".env": "SECRET=1", "note.md": "draft" });
  const [out, host, box] = [tmp("out"), path.join(tmp("host"), "p"), path.join(tmp("box"), "q")];
  const ref = "refs/drift/send/x";
  const sent = await makeBundle(pc, path.join(out, "send"), ref, { changes: true });
  if (!("ok" in sent)) throw new Error(JSON.stringify(sent));
  mkdirSync(host);
  expect(await importBundle(host, path.join(out, "send"), ref, sent)).toEqual({ ok: true });
  const refs = (): string => git(pc, "for-each-ref");
  /** What a host gives back, made by hand where it means harm. */
  const back = (r: string, ...more: string[]): string => { const f = path.join(tmp("back"), "b"); git(host, "bundle", "create", "-q", f, r, ...more); return f; };
  const take = (file: string, want: string, branch = "work"): ReturnType<typeof receiveBundle> => receiveBundle(pc, file, want, { host: "사무실 리눅스", branch }, box);
  return { pc, host, box, refs, back, take };
}

it("Git 프로젝트는 커밋하지 않은 변경까지 옮기고, 결과는 별도 브랜치로만 돌아온다", async () => {
  const w = await project();
  // As it was here: the change is still a change, and what is ignored stayed at home.
  expect([git(w.host, "status", "--porcelain"), git(w.host, "log", "--format=%s"), existsSync(path.join(w.host, ".env"))]).toEqual(["M a.txt\n?? note.md", "one", false]);
  const mine = [git(w.pc, "status", "--porcelain"), git(w.pc, "rev-parse", "HEAD"), all(w.pc)["note.md"]];
  put(w.host, { "b.txt": "host\n" });
  const ref = resultRef("T1");
  const file = path.join(tmp("r"), "b");
  const heads = git(w.pc, "rev-parse", "HEAD");
  expect(await makeBundle(w.host, file, ref, { have: [heads], changes: true })).toMatchObject({ ok: true, changes: true, branch: "main" });
  const got = await w.take(file, ref, "main");
  expect(got).toMatchObject({ ok: true, branch: "drift/사무실-리눅스/main", files: ["a.txt", "b.txt", "note.md"], influence: [] });
  expect([git(w.pc, "status", "--porcelain"), git(w.pc, "rev-parse", "HEAD"), all(w.pc)["note.md"]]).toEqual(mine);
  expect(git(w.pc, "show", "drift/사무실-리눅스/main:b.txt")).toBe("host");
  // The same again changes nothing; one that went another way does not replace it.
  expect(await w.take(file, ref, "main")).toMatchObject({ branch: "drift/사무실-리눅스/main" });
  put(w.host, { "b.txt": "other\n" });
  const second = path.join(tmp("r"), "b");
  await makeBundle(w.host, second, ref, { have: [heads], changes: true });
  expect(await w.take(second, ref, "main")).toMatchObject({ ok: true, branch: "drift/사무실-리눅스/main-2" });
  expect(git(w.pc, "for-each-ref", "refs/drift", "refs/tags")).toBe("");
  expect(readdirSync(w.box)).toEqual([]);
});

it("커밋하지 않은 새 비밀 파일은 보내지 않고 이름을 알리며, 이 컴퓨터의 상태는 그대로다", async () => {
  const pc = tmp("pc");
  git(pc, "init", "-q", "-b", "main");
  put(pc, { "a.txt": "one\n" });
  git(pc, "add", "-A"); git(pc, "commit", "-qm", "one");
  put(pc, { "sub/.env": "SECRET=1", "server.pem": "KEY", ".env.example": "SECRET=", "note.md": "x" });
  git(pc, "add", "server.pem");
  const before = git(pc, "status", "--porcelain");
  const file = path.join(tmp("out"), "b");
  const sent = await makeBundle(pc, file, "refs/drift/send/x", { changes: true });
  if (!("ok" in sent)) throw new Error(JSON.stringify(sent));
  expect(sent.left.sort()).toEqual(["server.pem", "sub/.env"]);
  expect(git(pc, "show", "--name-only", "--format=", sent.commit).split("\n")).toEqual([".env.example", "note.md"]);
  expect(git(pc, "status", "--porcelain")).toBe(before);
});

it.skipIf(process.platform === "win32")("Git이 없는 폴더를 옮겨도 실행 권한이 남고, 덮어쓰는 파일은 이 컴퓨터의 권한을 지킨다", () => {
  const [from, pc, staged] = [tmp("from"), tmp("pc"), path.join(tmp("staged"), "x")];
  put(from, { "build.sh": "new", "tool.sh": "x", "a.txt": "x" });
  for (const f of ["build.sh", "tool.sh"]) chmodSync(path.join(from, f), 0o755);
  chmodSync(path.join(from, "build.sh"), 0o644);
  put(pc, { "build.sh": "old" });
  chmodSync(path.join(pc, "build.sh"), 0o755);
  const pack = path.join(tmp("pack"), "p");
  writePack(from, listFolder(from).files, pack);
  const r = unpack(pack, staged);
  if (!("ok" in r)) throw new Error(r.error);
  const names = r.head.files.map((f) => f.path);
  expect(applyPack(pc, staged, r.head, { "build.sh": hashFile(path.join(pc, "build.sh")) }, { only: names, host: "h", keep: tmp("keep") })).toMatchObject({ ok: true });
  const runs = (f: string): boolean => (statSync(path.join(pc, f)).mode & 0o100) !== 0;
  expect(names.map((f) => [f, runs(f)])).toEqual([["a.txt", false], ["build.sh", true], ["tool.sh", true]]);
});

it("요청하지 않은 ref가 하나라도 있거나 이름이 다르거나 깨진 bundle은 전체를 거절한다", async () => {
  const w = await project();
  git(w.host, "commit", "-qam", "work");
  const ref = resultRef("T1");
  git(w.host, "update-ref", ref, "HEAD");
  git(w.host, "branch", "extra"); git(w.host, "tag", "v1");
  const before = [w.refs(), all(w.pc)];
  for (const more of ["extra", "v1", "HEAD"]) expect(await w.take(w.back(ref, more), ref)).toMatchObject({ error: "unexpected_refs" });
  expect(await w.take(w.back("refs/heads/extra"), ref)).toMatchObject({ error: "unexpected_refs" });
  const cut = w.back(ref);
  writeFileSync(cut, readFileSync(cut).subarray(0, -30));
  expect(await w.take(cut, ref)).toMatchObject({ error: "damaged" });
  expect([w.refs(), all(w.pc)]).toEqual(before);
});

it("저장소 밖을 가리키는 링크, .git으로 읽히는 이름, 겹치는 이름이 어느 커밋에든 있으면 전체를 거절한다", async () => {
  const w = await project();
  const base = git(w.host, "rev-parse", "HEAD");
  const before = [w.refs(), all(w.pc)];
  const blob = (text: string): string => execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: w.host, input: text, encoding: "utf8" }).trim();
  /** A commit with one entry that no ordinary git would make. */
  const evil = (mode: string, name: string, text: string, sub = false): string => {
    const raw = (n: string, m: string, id: string): Buffer => Buffer.concat([Buffer.from(`${m} ${n}\0`), Buffer.from(id, "hex")]);
    const tree = (b: Buffer): string => execFileSync("git", ["hash-object", "-w", "-t", "tree", "--literally", "--stdin"], { cwd: w.host, input: b, encoding: "utf8" }).trim();
    let t = tree(raw(name, mode, blob(text)));
    if (sub) t = tree(raw("dir", "40000", t));
    return git(w.host, "commit-tree", t, "-p", base, "-m", "x");
  };
  const cases: Array<[string, string]> = [
    [evil("120000", "out", "../../etc/passwd"), "bad_link"], [evil("120000", "out", "/etc/passwd"), "bad_link"], [evil("120000", "up", "../..", true), "bad_link"],
    // Up again behind a name that is itself a link, and the way Windows reads it.
    [evil("120000", "x", "a/b/c/l/../../../../out"), "bad_link"], [evil("120000", "x", "..\\..\\out"), "bad_link"],
    [evil("100644", "git~1", "x"), "name_git"], [evil("100644", "con.txt", "x"), "name_reserved"], [evil("100644", "a:b", "x"), "name_characters"],
  ];
  for (const [commit, error] of cases) {
    // Hidden under a clean last commit it is refused as well.
    const clean = git(w.host, "commit-tree", `${base}^{tree}`, "-p", commit, "-m", "clean");
    for (const c of [commit, clean]) {
      const ref = resultRef("T1");
      git(w.host, "update-ref", ref, c);
      const r = await w.take(w.back(ref), ref);
      expect([error, "damaged"]).toContain("error" in r ? r.error : "taken");
    }
  }
  for (const name of [".git", ".GIT"]) {
    const ref = resultRef("T1");
    git(w.host, "update-ref", ref, evil("100644", name, "x", true));
    expect(await w.take(w.back(ref), ref)).toHaveProperty("error");
  }
  expect([w.refs(), all(w.pc)]).toEqual(before);
}, process.platform === "win32" ? 120_000 : 20_000);

it.skipIf(process.platform === "win32")("훅·필터·서브모듈이 든 커밋은 받아도 아무것도 실행하지 않고 영향 파일로 알린다", async () => {
  const w = await project();
  const ran = path.join(tmp("ran"), "x");
  const hook = `#!/bin/sh\ntouch '${ran}'\n`;
  for (const name of ["reference-transaction", "post-checkout", "post-merge", "pre-auto-gc"]) { put(path.join(w.pc, ".git/hooks"), { [name]: hook }); chmodSync(path.join(w.pc, ".git/hooks", name), 0o755); }
  git(w.pc, "config", "filter.x.smudge", `touch '${ran}'`);
  git(w.pc, "config", "core.fsmonitor", `touch '${ran}'; true`);
  put(w.host, { ".gitattributes": "* filter=x\n", ".husky/pre-commit": hook, "package.json": "{}", ".gitmodules": `[submodule "s"]\n\tpath = s\n\turl = ext::touch ${ran}\n` });
  git(w.host, "add", "-A");
  git(w.host, "update-index", "--add", "--cacheinfo", `160000,${git(w.host, "rev-parse", "HEAD")},s`);
  git(w.host, "commit", "-qm", "work");
  const ref = resultRef("T1");
  git(w.host, "update-ref", ref, "HEAD");
  expect(await w.take(w.back(ref), ref)).toMatchObject({ ok: true, influence: [".gitattributes", ".gitmodules", ".husky/pre-commit", "package.json"] });
  expect(existsSync(ran)).toBe(false);
});

it("syncs the sent dirty snapshot, keeps staging and refuses concurrent changes, deletes and startup files", async () => {
  const repo = tmp("sync");
  try {
    git(repo, "init", "-b", "main");
    git(repo, "config", "core.autocrlf", "false");
    put(repo, { "a.txt": "one\n", "b.txt": "original" });
    git(repo, "add", ".");
    git(repo, "commit", "-m", "base");
    put(repo, { "a.txt": "draft\n" });
    const bundle = async () => {
      const b = await makeBundle(repo, path.join(repo, ".git", "carry.bundle"), resultRef("T1"), { changes: true });
      if ("error" in b) throw Error(b.error);
      return b.commit;
    };
    const sent = await bundle();
    put(repo, { "a.txt": "result\n", "new.txt": "new" });
    const result = await bundle();
    rmSync(path.join(repo, "new.txt"));
    put(repo, { "a.txt": "mine\n", "b.txt": "staged" });
    git(repo, "add", "b.txt");
    const sync = () => syncGit(repo, sent, result, "main");
    expect(await sync()).toBeNull();
    expect(existsSync(path.join(repo, "new.txt"))).toBe(false);
    rmSync(path.join(repo, "a.txt"));
    expect(await sync()).toBeNull();
    put(repo, { "a.txt": "draft\n" });
    expect(await syncGit(repo, sent, result, "other")).toBeNull();
    expect(await sync()).toBe(2);
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("result\n");
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("b.txt");
    put(repo, { "package.json": "{}" });
    expect(await syncGit(repo, result, await bundle(), "main")).toBeNull();
    expect(await syncGit(repo, result, sent, "main")).toBeNull();
  } finally { rmSync(repo, { recursive: true, force: true }); }
}, 30000);

it("new chats share the project repository across restarts but keep separate worktrees and edits", async () => {
  const root = tmp("chat");
  const pc = path.join(root, "pc");
  const workFolder = path.join(root, "work");
  const dataDir = path.join(root, "data");
  let seq = 0;
  async function send(workspace: string) {
    const route = hostProjects({ workFolder, dataDir, core: {} as never, transfers: {} as never });
    const incoming = path.join(dataDir, "incoming", String(++seq));
    mkdirSync(incoming, { recursive: true });
    const file = path.join(incoming, "send");
    const ref = "refs/drift/send/0123456789abcdef";
    const b = await makeBundle(pc, file, ref, { changes: true });
    if ("error" in b) throw Error(b.error);
    const result = await route["host:project-import"]!({ file, name: "demo", workspace, kind: "git", ref, ...b }, { id: "pc", name: "pc" }) as { dir: string };
    expect(result).toHaveProperty("dir");
    return result.dir;
  }
  const common = (d: string) => git(d, "rev-parse", "--path-format=absolute", "--git-common-dir");
  try {
    mkdirSync(pc);
    git(pc, "init", "-q", "-b", "main");
    put(pc, { "a.txt": "committed" });
    git(pc, "add", "."); git(pc, "commit", "-qm", "init");
    const first = await send("a".repeat(64));
    put(first, { "a.txt": "busy" });
    put(pc, { "a.txt": "new draft", "note.txt": "new" });
    const next = await send("a".repeat(64));
    expect(next).not.toBe(first);
    expect(common(next)).toBe(common(first));
    expect(git(next, "branch", "--show-current")).not.toBe("main");
    expect(git(next, "status", "--porcelain")).toBe("M a.txt\n?? note.txt");
    expect(readFileSync(path.join(next, "a.txt"), "utf8")).toBe("new draft");
    expect(readFileSync(path.join(first, "a.txt"), "utf8")).toBe("busy");
    expect(common(await send("b".repeat(64)))).not.toBe(common(first));
    rmSync(path.join(first, ".git", "drift-workspace"));
    expect(common(await send("a".repeat(64)))).not.toBe(common(first));
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
