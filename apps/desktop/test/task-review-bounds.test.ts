/** What a review covers, with real repositories: a change the report names is never passed over as "nothing changed". */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { changeDetails, changedFiles, gitRootOf, takeSnapshot, trackedOf } from "../electron/tasks/git-tree";
import type { LocalVerify } from "../src/shared/task-core";
import { world } from "./helpers/engine-world";

// A case starts several real Git processes in multiple repositories, like task-git-tree.
if (process.platform === "win32") vi.setConfig({ testTimeout: 30_000 });

const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "pipe", env: { ...process.env, ...(old ? { GIT_COMMITTER_DATE: "2020-01-01T12:00:00Z" } : {}) } }).toString().trim();
let old = false;
const put = (file: string, text = "print(1)\n"): void => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const commit = (dir: string): void => { old = true; git(dir, "add", "-A"); git(dir, "commit", "-qm", "c"); old = false; };

let base = "";
beforeEach(() => { base = mkdtempSync(path.join(os.tmpdir(), "drift-bounds-")); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });
afterEach(() => { vi.useRealTimers(); rmSync(base, { recursive: true, force: true }); });
const until = async (ok: () => unknown): Promise<void> => {
  // Several real Git commands can still be running after four seconds on Windows.
  // Keep this wait bounded by the enclosing test's deadline.
  const attempts = process.platform === "win32" ? 1500 : 400;
  for (let i = 0; i < attempts; i++) { await delay(10); await vi.advanceTimersByTimeAsync(0); if (ok()) return; }
  throw new Error("timeout");
};

// Each case gets independent files, objects, index and refs. Never copy a linked worktree.
let fixtures = "";
beforeAll(() => {
  fixtures = mkdtempSync(path.join(os.tmpdir(), "drift-bounds-fixtures-"));
  const top = path.join(fixtures, "top");
  const repo = path.join(fixtures, "repo");
  put(path.join(top, ".gitignore"), "cache/\n.claude/worktrees/\n");
  put(path.join(top, "app/start.py"));
  git(top, "init", "-q", "-b", "main");
  commit(top);
  put(path.join(repo, "src/a.py"));
  put(path.join(repo, "b.py"));
  git(repo, "init", "-q", "-b", "main");
  commit(repo);
  const ready = path.join(fixtures, "ready");
  cpSync(repo, ready, { recursive: true });
  waits(ready);
});
afterAll(() => { if (fixtures) rmSync(fixtures, { recursive: true, force: true }); });

/** A repository that ignores `inner`, which is one of its own. */
async function scene(inner = "cache/a/b/lib", o: { own?: boolean; under?: string; verify?: (dir: string) => Promise<LocalVerify>; cwd?: string; prepare?: (repo: string) => void } = {}) {
  const top = path.join(base, o.under ?? "", "main");
  const repo = path.join(top, inner);
  cpSync(path.join(fixtures, "top"), top, { recursive: true });
  if (o.own) {
    renameSync(top, path.join(base, "source"));
    git(path.join(base, "source"), "worktree", "add", "-qb", "task", top);
    git(top, "worktree", "add", "-qb", "side", repo);
  } else {
    cpSync(path.join(fixtures, o.prepare === waits ? "ready" : "repo"), repo, { recursive: true });
  }
  if (o.own || o.prepare !== waits) o.prepare?.(repo);
  const h = world({ deps: { ...(o.verify ? { verify: o.verify } : {}), addWorktree: async () => ({ path: top }), snapshot: takeSnapshot, changedFiles, changeDetails, trackedOf, topOf: async (p) => (await gitRootOf(p)) ?? p } });
  const id = await h.start("Update Python code", { worktree: Boolean(o.own), cwd: o.own ? path.join(base, "source") : path.join(top, o.cwd ?? "") });
  await until(() => h.w.tokens[id]);
  await h.work(id);
  const report = async (...files: string[]): Promise<void> => {
    const n = h.t(id).qa.length;
    await h.report(id, { changed_files: files, summary: `done ${n}` });
    await until(() => h.t(id).qa.length > n && (h.t(id).status === "done" || h.w.tokens[`${id}.Q1`]));
  };
  const pass = async (): Promise<void> => { await h.work(`${id}.Q1`); await h.pass(`${id}.Q1`); await until(() => h.t(id).qa.at(-1)!.verdict); };
  return { h, id, top, repo, report, pass, t: () => h.t(id) };
}

const A = "cache/a/b/lib/src/a.py";
it("reviews a commit that was only taken over", async () => {
  const s = await scene(undefined, { prepare: (r) => { git(r, "switch", "-qc", "ready"); put(path.join(r, "src/a.py"), "print(2)\n"); commit(r); git(r, "switch", "-q", "main"); } });
  git(s.repo, "merge", "-q", "--ff-only", "ready");
  await s.report(A);
  expect(s.t()).toMatchObject({ status: "checking" });
  expect(s.t().qa[0]!.files.join()).toContain("src/a.py");
});
it("reviews a copy that kept its old time, and a folder that was deleted", async () => {
  put(path.join(base, "old.py"), "print(3)\n");
  await delay(1100);
  const s = await scene();
  cpSync(path.join(base, "old.py"), path.join(s.repo, "src/a.py"), { preserveTimestamps: true });
  await s.report(A);
  expect(s.t().status).toBe("checking");
});
it("reviews a deletion that took the folder along", async () => {
  const s = await scene();
  git(s.repo, "rm", "-qr", "src");
  await s.report(A);
  expect(s.t().status).toBe("checking");
});
it("understands a path that leads out of the task's folder", async () => {
  const s = await scene("cache/lib", { cwd: "app" });
  put(path.join(s.repo, "src/a.py"), "print(2)\n");
  await s.report("../cache/lib/src/a.py");
  expect(s.t().qa[0]).toMatchObject({ files: ["cache/lib/src/a.py"] });
});
it("reviews a worktree that was made inside the task's own", async () => {
  const s = await scene(".claude/worktrees/fix", { own: true });
  put(path.join(s.repo, "app/start.py"), "print(2)\n");
  await s.report(".claude/worktrees/fix/app/start.py");
  expect(s.t().qa[0]).toMatchObject({ files: [".claude/worktrees/fix/app/start.py"] });
});
it("does not pass what was moved away or replaced during the review", async () => {
  const s = await scene();
  put(path.join(s.repo, "src/a.py"), "print(2)\n");
  await s.report(A);
  renameSync(s.repo, path.join(base, "moved"));
  put(path.join(s.repo, "src/a.py"), "print(6)\n");
  await s.pass();
  expect(s.t()).toMatchObject({ status: "waiting", statusReason: "qa_moved", qaStale: true });
});
it("keeps an eye on a repository the report names, also when it was clean", async () => {
  const s = await scene("cache/lib");
  put(path.join(s.top, "app/start.py"), "print(2)\n");
  await s.report("app/start.py", "cache/lib/src/a.py");
  put(path.join(s.repo, "b.py"), "print(4)\n");
  await s.pass();
  expect(s.t()).toMatchObject({ status: "waiting", statusReason: "qa_moved" });
});
it("gives no earlier pass to a repository nobody had looked at", async () => {
  const s = await scene("cache/lib");
  put(path.join(s.top, "app/start.py"), "print(2)\n");
  put(path.join(s.repo, "src/a.py"), "print(2)\n");
  await s.report("app/start.py");
  expect(s.t().qa[0]!.left).toEqual(["cache/lib"]);
  await s.pass();
  await s.h.endTurn(s.id);
  s.h.e.instruct(s.id, "Also include cache/lib");
  await s.h.settle(3000);
  await s.h.work(s.id);
  await s.report("cache/lib/");
  expect(s.t()).toMatchObject({ status: "checking" });
  expect(s.t().qa[1]).toMatchObject({ files: ["cache/lib/src/a.py"], kinds: ["func"] });
});

const waits = (r: string): void => { git(r, "switch", "-qc", "ready"); put(path.join(r, "src/a.py"), "print(2)\n"); commit(r); git(r, "switch", "-q", "main"); };
const forward = (r: string): string => git(r, "merge", "-q", "--ff-only", "ready");
it.each(["build", "test"])("does not judge a file by the folder its repository lies in (%s)", async (under) => {
  const s = await scene(undefined, { prepare: waits, under });
  forward(s.repo);
  await s.report(A);
  expect(s.t()).toMatchObject({ status: "checking", qa: [{ files: [A], kinds: ["func"] }] });
});
it("runs the checks of the repository a file was found in", async () => {
  const asked: string[] = [];
  const s = await scene(undefined, { prepare: waits, verify: async (dir) => { asked.push(dir); return { status: "failed", summary: "" }; } });
  forward(s.repo);
  await s.h.report(s.id, { changed_files: [A] });
  await until(() => s.t().status === "waiting");
  expect(s.t()).toMatchObject({ statusReason: "verify_failed", qa: [{ verdict: "unverified" }] });
  expect(s.h.w.tokens[s.id + ".Q1"]).toBeUndefined();
  expect(asked.map((d) => d.endsWith("cache/a/b/lib"))).toEqual([true]);
});
it("finds it also from the top of the repository when the task works below it", async () => {
  const s = await scene(undefined, { prepare: waits, cwd: "app" });
  forward(s.repo);
  await s.report(A);
  expect(s.t()).toMatchObject({ status: "checking", qa: [{ files: [A] }] });
});
it("does not pass it when it is gone, and notices when it changes later", async () => {
  const s = await scene(undefined, { prepare: waits });
  forward(s.repo);
  await s.report(A);
  await s.pass();
  expect(s.t().status).toBe("done");
  put(path.join(s.repo, "src/a.py"), "print(7)\n");
  await s.h.e.checkCurrent(s.id);
  expect(s.t().qaStale).toBe(true);
  const u = path.join(base, "2");
  mkdirSync(u);
  base = u;
  const o = await scene(undefined, { prepare: waits });
  forward(o.repo);
  await o.report(A);
  renameSync(o.repo, path.join(base, "moved"));
  await o.pass();
  expect(o.t()).toMatchObject({ status: "waiting", statusReason: "qa_moved" });
  base = path.dirname(u);
});
it("does not pass when a clean repository the report names is gone", async () => {
  const s = await scene("cache/lib");
  put(path.join(s.top, "app/start.py"), "print(2)\n");
  await s.report("app/start.py", "cache/lib/src/a.py");
  renameSync(s.repo, path.join(base, "moved"));
  await s.pass();
  expect(s.t()).toMatchObject({ status: "waiting", statusReason: "qa_moved" });
});
it("gives no earlier pass to what is found in a later round only", async () => {
  const s = await scene(undefined, { prepare: waits });
  put(path.join(s.top, "app/start.py"), "print(2)\n");
  await s.report("app/start.py");
  await s.pass();
  await s.h.endTurn(s.id);
  s.h.e.instruct(s.id, "Take over the library, too");
  await s.h.settle(3000);
  await s.h.work(s.id);
  forward(s.repo);
  await s.report(A);
  expect(s.t()).toMatchObject({ status: "checking" });
  expect(s.t().qa[1]).toMatchObject({ files: [A], kinds: ["func"] });
});
it.each([["app", "./../cache/lib/src/a.py"], ["app", "src/../../cache/lib/src/a.py"], ["", "app/../cache/lib/src/a.py"]])("understands a path with steps back in it (%s: %s)", async (cwd, name) => {
  const s = await scene("cache/lib", { cwd });
  put(path.join(s.repo, "src/a.py"), "print(2)\n");
  await s.report(name);
  expect(s.t().qa[0]).toMatchObject({ files: ["cache/lib/src/a.py"] });
});

const T = "cache/a/b/lib/tests/test_value.py";
/** Copied with an old time: git alone does not tell. */
const copied = (file: string): void => { put(file, "assert 2 == 1\n"); utimesSync(file, new Date(2020, 0, 1), new Date(2020, 0, 1)); };
it("does not let the checks of one repository vouch for another without any", async () => {
  const s = await scene(undefined, { prepare: (r) => { put(path.join(r, "tests/test_value.py"), "assert 1 == 1\n"); commit(r); }, verify: async (dir) => (dir.endsWith("lib") ? { status: "skipped", summary: "" } : { status: "passed", summary: "ok" }) });
  copied(path.join(s.repo, "tests/test_value.py"));
  put(path.join(s.top, "tests/test_app.py"), "assert 1\n");
  await s.report(T, "tests/test_app.py");
  expect(s.t()).toMatchObject({ status: "checking", qa: [{ reason: "testsNotRun" }] });
});
it("does not keep a pass for tests that came later and that nobody ran", async () => {
  const s = await scene(undefined, { prepare: (r) => { put(path.join(r, "tests/test_value.py"), "assert 1 == 1\n"); commit(r); }, verify: async () => ({ status: "skipped", summary: "" }) });
  put(path.join(s.top, "app/start.py"), "print(2)\n");
  await s.report("app/start.py");
  await s.pass();
  await s.h.endTurn(s.id);
  s.h.e.instruct(s.id, "The library, too");
  await s.h.settle(3000);
  await s.h.work(s.id);
  copied(path.join(s.repo, "tests/test_value.py"));
  await s.report(T);
  expect(s.t()).toMatchObject({ status: "checking" });
});
it("finds both files that the same path leads to", async () => {
  const s = await scene("app/cache/a/b/lib", { cwd: "app", prepare: waits });
  put(path.join(s.top, "app/start.py"), "print(3)\n");
  forward(s.repo);
  put(path.join(s.top, "cache/a/b/lib/src/a.py"), "print(9)\n");
  git(s.top, "add", "-f", "cache/a/b/lib/src/a.py");
  await s.report(path.join(s.top, "cache/a/b/lib/src/a.py"), "./cache/a/b/lib/src/a.py");
  expect(s.t().qa[0]!.files).toEqual(expect.arrayContaining(["cache/a/b/lib/src/a.py", "app/cache/a/b/lib/src/a.py"]));
});
it("does not pass when a clean worktree next to it became a plain folder", async () => {
  const side = path.join(base, "side");
  const s = await scene(undefined, { prepare: () => git(path.join(base, "main"), "worktree", "add", "-qb", "side", side) });
  put(path.join(s.top, "app/start.py"), "print(2)\n");
  await s.report("app/start.py", "../side/app/start.py");
  renameSync(side, path.join(base, "moved"));
  put(path.join(side, "app/start.py"), "print(8)\n");
  await s.pass();
  expect(s.t()).toMatchObject({ status: "waiting", statusReason: "qa_moved" });
});
