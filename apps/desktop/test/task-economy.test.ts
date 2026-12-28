/** Nothing is paid for twice: reviews, project checks, rounds over remarks. */
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentId, registerVerifyIpc } from "../electron/verify-runner";
import { detectKind } from "../src/shared/work-kind";
import { timesOf } from "../src/shared/task-standing";
import { world } from "./helpers/engine-world";

const defect = (title: string, severity: string) => ({ title, severity, steps: "1", expected: "a", actual: "b" });

describe("reviews", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const changed = async (h: ReturnType<typeof world>, extra = {}) => {
    const id = await h.start("Do it", extra);
    await h.work(id);
    h.w.tree.files = { "src/a.py": "1" };
    return id;
  };
  const review = { tasks: [{ goal: "Review the change", done_criteria: ["findings"], role: "review" }] };

  it("does not let the lead buy a review of its own change that Drift makes anyway, but does what the user wants", async () => {
    const h = world();
    const id = await changed(h);
    expect(await h.call(id, "task_delegate", review)).toMatchObject({ error: expect.stringContaining("reviewed independently") });
    expect(h.e.get(`${id}.1`)).toBeUndefined();
    expect(await h.call(id, "task_delegate", review)).toMatchObject({ text: expect.stringContaining(`${id}.1`) });
  });

  it("reviews at once what was there before, and where Drift does not review", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    expect(await h.call(id, "task_delegate", review)).toHaveProperty("text");
    const off = world({ settings: { policy: { qa: "off" } } });
    expect(await off.call(await changed(off), "task_delegate", review)).toHaveProperty("text");
  });

  it("narrows each further look of a reviewer, and says when they do not end", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", review);
    const part = `${id}.1`;
    expect(h.w.prompts[part]![0]).toContain("high and medium block");
    await h.endTurn(id);
    for (let n = 1; n <= 2; n++) {
      await h.work(part);
      await h.report(part);
      await h.endTurn(part);
      await h.work(id);
      const r = await h.call(id, "task_message", { to: part, text: "다시 봐 주세요" });
      expect(h.w.sent.at(-1)).toMatchObject({ taskId: part, text: expect.stringContaining("Look only at your blocking findings") });
      expect(JSON.stringify(r).includes("look 3")).toBe(n === 2);
      await h.endTurn(id);
    }
  });

  it("sends back what blocks, and keeps the rest for later", async () => {
    const h = world();
    const id = await changed(h);
    await h.report(id);
    const q = `${id}.Q1`;
    await h.work(q);
    await h.endTurn(id);
    await h.call(q, "qa_report", { verdict: "fail", summary: "결함", defects: [defect("Loses data", "high"), defect("Odd spacing", "low")] });
    const text = h.w.sent.at(-1)!.text;
    expect(text).toMatch(/1\. \[functional, high\] Loses data/);
    expect(text).not.toContain("2. [");
    expect(text).toMatch(/Not blocking[^]*- Odd spacing/);
    await h.endTurn(q);
    await h.sig(id, "working");
    h.w.tree.files = { "src/a.py": "2" };
    await h.report(id);
    await h.work(q);
    await h.pass(q, { defects: [defect("Odd spacing", "low"), defect("odd  spacing!", "low")] });
    expect(h.t(id)).toMatchObject({ status: "done", proposals: [{ title: "Odd spacing", reason: "1\nExpected: a\nActual: b" }] });
  });

  it("gives the reviewer its scope and what was checked already, so that neither the product nor a test is gone through twice", async () => {
    const h = world();
    const id = await changed(h);
    await h.report(id, { checks: ["login.test.ts: 12 passed"] });
    const brief = h.w.prompts[`${id}.Q1`]![0]!;
    expect(brief).toMatch(/implementer says it ran\n- login\.test\.ts: 12 passed[^]*not your evidence/);
    expect(brief).toContain("Set the scope before you start, from the difference");
    expect(brief).toContain("has nothing to do with it, is low, unless it seriously endangers data or security");
    const none = world();
    const other = await changed(none);
    await none.report(other);
    expect(none.w.prompts[`${other}.Q1`]![0]).not.toContain("implementer says it ran");
  });

  it("sees the same defect again although the remarks differ", async () => {
    const h = world();
    const id = await changed(h);
    const q = `${id}.Q1`;
    for (const [n, remark] of ["x", "y"].entries()) {
      h.w.tree.files = { "src/a.py": `v${n}` };
      if (n) await h.sig(id, "working");
      await h.report(id);
      await h.work(q);
      await h.call(q, "qa_report", { verdict: "fail", summary: "결함", defects: [defect("Loses data", "high"), defect(remark, "low")] });
      await h.endTurn(q);
      await h.endTurn(id);
    }
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_same" });
  });

  it("tells the reviewer that a change is small only when all of it is known and nothing is risky", async () => {
    const brief = async (d?: { added: string[]; removed: string[] }) => {
      const h = world();
      const id = await changed(h);
      if (d) h.w.diffs["src/a.py"] = d;
      await h.report(id);
      return h.w.prompts[`${id}.Q1`]![0]!;
    };
    expect(await brief({ added: ["x = f(2)"], removed: ["y = 1"] })).toContain("small change: 2 changed lines");
    expect(await brief({ added: ["password = f(2)"], removed: ["y = 1"] })).not.toContain("small change");
    expect(await brief({ added: Array.from({ length: 60 }, (_, i) => `x${i} = f(${i})`), removed: [] })).not.toContain("small change");
    expect(await brief()).not.toContain("small change");
  });

  it("does not count the rest between two rounds as a reviewer's work, nor an account's limit as the user's", async () => {
    let at = 1_000;
    const h = world({ deps: { now: () => at } });
    const id = await changed(h);
    await h.report(id);
    const q = `${id}.Q1`;
    await h.work(q);
    await h.endTurn(id);
    at += 1_000;
    await h.failQa(q);
    await h.endTurn(q);
    await h.sig(id, "working");
    at += 50_000;
    h.w.tree.files = { "src/a.py": "2" };
    await h.report(id);
    expect(h.t(q).spent).toMatchObject({ running: 1_000, done: 50_000 });
    expect(timesOf({ activeMs: 0, startedAt: 0, createdAt: 0, spent: { limit: 5 }, statusAt: 10, status: "waiting", waitingFor: "limit" }, 20).parts).toMatchObject({ limit: 15, user: 0 });
  });

  it("runs the project's checks for the lead; a check the user asks for is always new", async () => {
    const calls: unknown[] = [];
    const h = world({ deps: { verify: async (cwd, o) => { calls.push([cwd, Boolean(o?.fresh)]); return { status: "passed", summary: "npm test" }; } } });
    const id = await changed(h);
    expect(await h.call(id, "project_checks", {})).toMatchObject({ text: expect.stringContaining("passed: npm test") });
    await h.report(id);
    await h.work(`${id}.Q1`);
    expect(await h.call(`${id}.Q1`, "project_checks", {})).toHaveProperty("error");
    await h.pass(`${id}.Q1`);
    h.e.recheck(id);
    await h.settle();
    expect(calls).toEqual([["/p", false], ["/p", false], ["/p", true]]);
  });

  it("answers a call for checks that take long, and takes the wait up again", async () => {
    let end = (_: unknown): void => undefined;
    let runs = 0;
    const h = world({ deps: { verify: () => { runs++; return new Promise((r) => { end = r as typeof end; }); } } });
    const id = await changed(h);
    const first = h.call(id, "project_checks", {});
    await h.settle(240_000);
    expect(await first).toMatchObject({ text: expect.stringContaining("Still running") });
    const second = h.call(id, "project_checks", {});
    end({ status: "failed", summary: "npm test", detail: "1 failed" });
    expect(await second).toMatchObject({ text: expect.stringContaining("1 failed") });
    expect(runs).toBe(1);
  });
});

it("runs the checks of a repository within the folder, as the review does", async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  const h = world({ deps: { topOf: async () => "/p", verify: async (cwd) => { calls.push(cwd); return cwd === "/p/lib" ? { status: "passed", summary: "npm test" } : { status: "skipped", summary: "" }; }, changedFiles: async () => ["lib/a.js"] } });
  h.w.tree = { git: false, head: "", files: {}, repos: { lib: { git: true, head: "h", files: {} } } };
  const id = await h.start();
  await h.work(id);
  expect(await h.call(id, "project_checks", {})).toMatchObject({ text: expect.stringContaining("passed") });
  expect(calls).toEqual(["/p/lib"]);
  vi.useRealTimers();
});

describe("the project's checks", process.platform === "win32" ? { timeout: 30_000 } : {}, () => {
  let dir = "";
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" }).toString();
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "drift-economy-"));
    writeFileSync(path.join(dir, ".gitignore"), "ran\ndata/\n.env\n");
    writeFileSync(path.join(dir, "a.js"), "1\n");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "c");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const setup = async (script: string) => {
    const handlers = new Map<string, (e: unknown, p: unknown) => Promise<unknown>>();
    const { runChecks } = registerVerifyIpc({ handle: (k: string, f: never) => handlers.set(k, f) } as never, { dataDir: () => path.join(dir, "data") });
    const commands = (s: string) => handlers.get("verify:set-config")!(null, { cwd: dir, commands: [`${JSON.stringify(process.execPath)} -e ${JSON.stringify(s)}`] });
    await commands(script);
    return { runChecks, commands, runs: () => readFileSync(path.join(dir, "ran"), "utf8").length };
  };
  const RAN = "require('fs').appendFileSync('ran','x')";

  it("are not run twice on the same files, also when they were committed in between", async () => {
    const { runChecks, commands, runs } = await setup(RAN);
    writeFileSync(path.join(dir, "a.js"), "2\n");
    writeFileSync(path.join(dir, "new.js"), "1\n");
    expect(await runChecks(dir)).toMatchObject({ status: "passed" });
    git("add", "-A");
    git("commit", "-qm", "d");
    expect(await runChecks(dir)).toMatchObject({ status: "passed" });
    expect(runs()).toBe(1);
    await runChecks(dir, { fresh: true });
    expect(runs()).toBe(2);
    appendFileSync(path.join(dir, "a.js"), "3\n");
    await runChecks(dir);
    expect(runs()).toBe(3);
    writeFileSync(path.join(dir, ".env"), "A=1");
    await runChecks(dir);
    expect(runs()).toBe(4);
    await commands(`${RAN};1`);
    await runChecks(dir);
    expect(runs()).toBe(5);
  });

  it("are run again after a failure, and when files changed while they ran", async () => {
    const bad = await setup(`${RAN};process.exit(1)`);
    await bad.runChecks(dir);
    expect(await bad.runChecks(dir)).toMatchObject({ status: "failed" });
    expect(bad.runs()).toBe(2);
    await bad.commands(`${RAN};require('fs').appendFileSync('a.js','x')`);
    await bad.runChecks(dir);
    await bad.runChecks(dir);
    expect(bad.runs()).toBe(4);
  });

  it("tells an edit of the same second and size", async () => {
    for (let i = 0; i < 8; i++) {
      writeFileSync(path.join(dir, "a.js"), `${i}\n`);
      git("add", "-A");
      const one = await contentId(dir);
      writeFileSync(path.join(dir, "a.js"), `${i + 1}\n`);
      expect(await contentId(dir)).not.toBe(one);
    }
  });

  it("names the files without touching the repository, and does not vouch for repositories within", async () => {
    writeFileSync(path.join(dir, "new.js"), "1\n");
    const before = [git("status", "--porcelain"), git("count-objects")];
    expect(await contentId(dir)).toBeTruthy();
    expect([git("status", "--porcelain"), git("count-objects")]).toEqual(before);
    execFileSync("git", ["init", "-q", path.join(dir, "inner")]);
    writeFileSync(path.join(dir, "inner/b.js"), "1\n");
    execFileSync("git", ["-C", path.join(dir, "inner"), "add", "-A"]);
    execFileSync("git", ["-C", path.join(dir, "inner"), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c"]);
    expect(await contentId(dir)).toBeNull();
    expect(await contentId(os.tmpdir())).toBeNull();
  });
});

it("takes a request that names a source file for development, wherever it is made", () => {
  for (const goal of ["coupon.js에 할인을 넣어 줘", "shop/hello.js의 인사말을 바꿔 줘", "main.py 정리", "src/a.test.ts 고쳐 줘"]) expect(detectKind(goal, { code: false })).toBe("dev");
  for (const goal of ["Next.js 소개 문서를 작성해 줘", "Node.js와 Deno 비교 보고서", "회의록 정리", "report.json.md 요약", "v1.go-live 공지"]) expect(detectKind(goal, { code: false })).not.toBe("dev");
});
