import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetLoginPath } from "@drift/host-local";
import { registerVerifyIpc } from "../electron/verify-runner";

type Handler = (e: unknown, payload?: unknown) => Promise<any>;

function setup(dataDir: string) {
  const handlers = new Map<string, Handler>();
  const ipc = {
    handle: (channel: string, fn: Handler) => {
      handlers.set(channel, fn);
    },
  };
  const { runChecks } = registerVerifyIpc(ipc as never, { dataDir: () => dataDir });
  const call = (channel: string, payload?: unknown) =>
    handlers.get(channel)!(null, payload);
  return { call, runChecks };
}

it("작업 파일이 같아도 스테이징·해제하면 지정 검사를 다시 실행한다", async () => {
  const { cwd, call, runChecks } = await fixture("");
  const git = (...args: string[]) => execFileSync("git", ["-C", cwd, ...args]);
  git("add", ".");
  git("commit", "-qm", "기준");
  await call("verify:set-config", { cwd, commands: ["git diff --cached --quiet"] });
  writeFileSync(path.join(cwd, "check.js"), "변경");
  expect((await runChecks(cwd)).status).toBe("passed");
  git("add", "check.js");
  expect((await runChecks(cwd)).status).toBe("failed");
  expect((await runChecks(cwd, { fresh: true })).status).toBe("failed");
  git("restore", "--staged", "check.js");
  expect((await runChecks(cwd)).status).toBe("passed");
}, 30_000);

/** Keeps a check running until the test writes the file `go`, so that a second request surely meets the first one. */
const UNTIL_GO = "setInterval(() => { if (require('fs').existsSync('go')) process.exit(); }, 10)";

async function fixture(script = UNTIL_GO) {
  const cwd = tempDir();
  execFileSync("git", ["-C", cwd, "init", "-q"]);
  writeFileSync(path.join(cwd, ".gitignore"), "ran\ngo\n.env\nnode_modules/\n");
  writeFileSync(path.join(cwd, "check.js"), `require('fs').appendFileSync('ran','x');${script}`);
  const api = setup(tempDir());
  await api.call("verify:set-config", { cwd, commands: ["node check.js"] });
  return { ...api, cwd, runs: () => readFileSync(path.join(cwd, "ran"), "utf8").length };
}

it("채팅과 업무가 같은 조건으로 요청하면 검사를 한 번만 실행하고 반복 요청은 그 결과를 쓴다", async () => {
  const { cwd, call, runChecks, runs } = await fixture();
  const chat = call("verify:run", { cwd });
  await vi.waitFor(() => expect(runs()).toBe(1), { timeout: 8000 });
  // The check cannot end before the second request has joined it.
  const task = runChecks(cwd, { progress: steps => { if (steps[0]?.reused && steps[0].status === "running") writeFileSync(path.join(cwd, "go"), ""); } });
  expect([(await chat).status, (await task).status]).toEqual(["passed", "passed"]);
  expect(runs()).toBe(1);
  const again = await runChecks(cwd);
  expect(again.steps?.[0]).toMatchObject({ reused: true, status: "passed" });
  expect((await call("verify:run", { cwd })).status).toBe("passed");
  expect(runs()).toBe(1);
}, 30000);

it("명시한 순서와 진행 시각을 유지하고 실패한 검사를 다시 실행한다", async () => {
  const { cwd, call, runChecks, runs } = await fixture("console.error('EPERM API_TOKEN=abcdef1234567890');process.exit(1)");
  await call("verify:set-config", { cwd, commands: ["node check.js --token abcdef1234567890", "node -v"] });
  const history: unknown[] = [];
  const result = await runChecks(cwd, { files: ["a.test.ts"], progress: steps => history.push(steps) });
  expect(result.cause).toBe("permission");
  expect(result.steps?.map(s => s.status)).toEqual(["failed", "skipped"]);
  expect(history[0]).toMatchObject([{ status: "queued" }, { status: "queued" }]);
  expect(history[1]).toMatchObject([{ status: "running" }, { status: "queued" }]);
  expect(history.at(-1)).toEqual(result.steps);
  const step = result.steps![0];
  expect(step.startedAt!).toBeGreaterThanOrEqual(step.queuedAt);
  expect(step.finishedAt!).toBeGreaterThanOrEqual(step.startedAt!);
  const chat = await call("verify:run", { cwd });
  expect(JSON.stringify([result, history, chat])).not.toContain("abcdef1234567890");
  expect(runs()).toBe(2);
}, 30000);

it("동시 요청 하나를 취소해도 나머지 요청은 완료한다", async () => {
  const { cwd, runChecks, runs } = await fixture();
  const controller = new AbortController();
  // Whichever of the two joins the other: one is cancelled while both wait for the same run, and only then it may end.
  const joined = (steps: { reused?: boolean; status: string }[]) => {
    if (steps.some(s => s.reused && s.status === "running")) controller.abort();
  };
  const first = runChecks(cwd, { signal: controller.signal, progress: joined });
  const second = runChecks(cwd, { progress: joined });
  expect((await first).status).toBe("error");
  writeFileSync(path.join(cwd, "go"), "");
  expect((await second).status).toBe("passed");
  expect(runs()).toBe(1);
}, 30000);

it("마지막 요청 취소 시 직접 실행한 프로세스를 종료하고 다음 요청을 실행한다", async () => {
  const { cwd, runChecks, runs, call } = await fixture(`
    if (require('fs').statSync('ran').size === 1) {
      require('fs').writeFileSync('pid', String(process.pid));
      setTimeout(() => {}, 10000);
    }
  `);
  const controller = new AbortController();
  await call("verify:set-config", { cwd, commands: [`"${process.execPath}" check.js`] });
  const pending = runChecks(cwd, { signal: controller.signal });
  const file = path.join(cwd, "pid");
  try {
    await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 8000 });
  } finally {
    controller.abort();
  }
  expect((await pending).status).toBe("error");
  const pid = Number(readFileSync(file, "utf8"));
  expect(pid).toBeGreaterThan(0);
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5000 });
  expect((await runChecks(cwd)).status).toBe("passed");
  expect(runs()).toBe(2);
}, 30000);

it("중단, 수동 요청, 설치 상태 및 환경 변경 후 재실행한다", async () => {
  const { cwd, runChecks, call, runs } = await fixture("");
  const controller = new AbortController();
  const canceled = await runChecks(cwd, { signal: controller.signal, progress: steps => {
    if (steps[0].status === "running") controller.abort();
  } });
  expect(canceled.steps?.[0].status).toBe("skipped");
  expect((await runChecks(cwd)).status).toBe("passed");
  await call("verify:run", { cwd, trigger: "manual" });
  expect(runs()).toBe(2);
  mkdirSync(path.join(cwd, "node_modules"));
  const lock = path.join(cwd, "node_modules", ".package-lock.json");
  for (const content of ["1", "2"]) {
    writeFileSync(lock, content);
    await runChecks(cwd);
  }
  expect(runs()).toBe(4);
  const previous = process.env.DRIFT_TEST_VERIFY_ENV;
  try {
    process.env.DRIFT_TEST_VERIFY_ENV = "changed";
    await runChecks(cwd);
    expect(runs()).toBe(5);
  } finally {
    if (previous === undefined) delete process.env.DRIFT_TEST_VERIFY_ENV;
    else process.env.DRIFT_TEST_VERIFY_ENV = previous;
  }
}, 30000);

function initRepo(dir: string): void {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init", "-q");
  writeFileSync(path.join(dir, "README.md"), "# test\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

function tempDir(): string {
  const d = mkdtempSync(path.join(os.tmpdir(), "drift-verify-"));
  tempDirs.push(d);
  return d;
}

describe("verify-runner IPC", () => {
  it("skips auto verify when only docs changed, runs on manual, and reports failures", async () => {
    const dir = tempDir();
    const scriptDir = tempDir();
    const dataDir = tempDir();
    initRepo(dir);
    const marker = path.join(dir, ".ran");
    const okScript = path.join(scriptDir, "ok.js");
    const failScript = path.join(scriptDir, "fail.js");
    writeFileSync(okScript, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "1");\n`);
    writeFileSync(
      failScript,
      `console.log("noise line"); console.error("src/app.ts(3,1): error TS2322: bad type"); process.exit(1);\n`
    );
    const node = JSON.stringify(process.execPath);
    const { call } = setup(dataDir);
    await call("verify:set-config", {
      cwd: dir,
      commands: [`${node} ${JSON.stringify(okScript)}`, `${node} ${JSON.stringify(failScript)}`],
      autoRetry: false,
    });

    // Docs-only change: auto trigger skips without running commands.
    writeFileSync(path.join(dir, "README.md"), "# changed\n");
    const skipped = await call("verify:run", { cwd: dir, trigger: "auto" });
    expect(skipped.status).toBe("skipped");
    expect(skipped.reason).toBe("no_code_changes");
    expect(existsSync(marker)).toBe(false);

    // Manual run still executes and stops at the failing command.
    const failed = await call("verify:run", { cwd: dir, trigger: "manual" });
    expect(failed.status).toBe("failed");
    expect(failed.commands).toHaveLength(2);
    expect(failed.commands[0].exitCode).toBe(0);
    expect(failed.commands[1].exitCode).toBe(1);
    expect(failed.errorSummary).toContain("error TS2322");
    expect(failed.summary).toContain("✓");
    expect(failed.summary).toContain("✗");
    expect(existsSync(marker)).toBe(true);

    // Code change + a passing command → auto verify passes.
    writeFileSync(path.join(dir, "src.ts"), "export const a = 1;\n");
    await call("verify:set-config", {
      cwd: dir,
      commands: [`${node} ${JSON.stringify(okScript)}`],
      autoRetry: true,
    });
    const passed = await call("verify:run", { cwd: dir, trigger: "auto" });
    expect(passed.status).toBe("passed");
    expect(passed.changedFiles).toContain("src.ts");
    expect(passed.commands[0].exitCode).toBe(0);
  });

  it("auto-detects package.json scripts and reports config views", async () => {
    const dir = tempDir();
    const dataDir = tempDir();
    initRepo(dir);
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        scripts: { typecheck: "tsc --noEmit", test: "vitest run" },
      })
    );
    const { call } = setup(dataDir);
    const view = await call("verify:get-config", { cwd: dir });
    expect(view.detected).toEqual(["npm run typecheck", "npm test"]);
    expect(view.configured).toBeNull();
    expect(view.effective).toEqual(["npm run typecheck", "npm test"]);
    expect(view.source).toBe("auto");
    expect(view.autoRetry).toBe(false);

    const saved = await call("verify:set-config", {
      cwd: dir,
      commands: ["npm run lint"],
      autoRetry: true,
    });
    expect(saved.source).toBe("config");
    expect(saved.effective).toEqual(["npm run lint"]);
    expect(saved.autoRetry).toBe(true);

    const reset = await call("verify:set-config", { cwd: dir, commands: null });
    expect(reset.source).toBe("auto");

    // Turned off on purpose: what the project has is shown, but not run.
    const off = await call("verify:set-config", { cwd: dir, commands: [] });
    expect(off).toMatchObject({ source: "none", configured: [], effective: [], detected: ["npm run typecheck", "npm test"] });
  });

  it("skips when there are no commands and when the folder is not a git repo", async () => {
    const dir = tempDir();
    const dataDir = tempDir();
    initRepo(dir);
    writeFileSync(path.join(dir, "a.ts"), "export {};\n");
    const { call } = setup(dataDir);
    const none = await call("verify:run", { cwd: dir, trigger: "manual" });
    expect(none.status).toBe("skipped");
    expect(none.reason).toBe("no_commands");

    const plain = tempDir();
    const notRepo = await call("verify:run", { cwd: plain, trigger: "manual" });
    expect(notRepo.status).toBe("skipped");
    expect(notRepo.reason).toBe("not_repo");
  }, 15_000);
});

describe("verify-runner: review fixes", () => {
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });

  it("runs root-detected scripts in the repo root when the card works in a subfolder", async () => {
    const dir = tempDir();
    const dataDir = tempDir();
    initRepo(dir);
    // check.js exists only at the root: running the script from the subfolder fails.
    writeFileSync(path.join(dir, "check.js"), "process.exit(0);\n");
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ scripts: { typecheck: "node check.js" } })
    );
    const sub = path.join(dir, "apps", "web");
    mkdirSync(sub, { recursive: true });
    writeFileSync(path.join(sub, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
    writeFileSync(path.join(sub, "a.ts"), "export {};\n");
    const { call } = setup(dataDir);
    const r = await call("verify:run", { cwd: sub, trigger: "manual" });
    expect(r.commands.map((c: any) => c.command)).toEqual(["npm run typecheck"]);
    expect(r.status).toBe("passed");

    // Configured commands are stored per repo, so they run from the repo root too.
    await call("verify:set-config", { cwd: sub, commands: ["node check.js"] });
    const configured = await call("verify:run", { cwd: sub, trigger: "manual" });
    expect(configured.status).toBe("passed");
  }, 30_000);

  it("lets a project turn auto verify off while manual runs still work", async () => {
    const dir = tempDir();
    const dataDir = tempDir();
    initRepo(dir);
    writeFileSync(path.join(dir, "a.ts"), "export {};\n");
    const node = JSON.stringify(process.execPath);
    const { call } = setup(dataDir);
    const view = await call("verify:get-config", { cwd: dir });
    expect(view.autoRun).toBe(true);
    const saved = await call("verify:set-config", {
      cwd: dir,
      commands: [`${node} -e "process.exit(0)"`],
      autoRun: false,
    });
    expect(saved.autoRun).toBe(false);
    const auto = await call("verify:run", { cwd: dir, trigger: "auto" });
    expect(auto.status).toBe("skipped");
    expect(auto.reason).toBe("auto_off");
    const manual = await call("verify:run", { cwd: dir, trigger: "manual" });
    expect(manual.status).toBe("passed");
  }, 15_000);

  it("auto verify only looks at files changed since the turn started", async () => {
    const dir = tempDir();
    const dataDir = tempDir();
    initRepo(dir);
    writeFileSync(path.join(dir, "old.ts"), "export const old = 1;\n");
    git(dir, "add", "old.ts");
    git(dir, "commit", "-q", "-m", "old");
    // Left-over uncommitted code edit from before this turn.
    writeFileSync(path.join(dir, "old.ts"), "export const old = 2;\n");
    const node = JSON.stringify(process.execPath);
    const { call } = setup(dataDir);
    await call("verify:set-config", { cwd: dir, commands: [`${node} -e "process.exit(0)"`] });

    // Q&A turn: nothing touched → skipped even though old.ts is dirty.
    await call("verify:turn-start", { cardId: "c1", cwd: dir });
    const qa = await call("verify:run", { cardId: "c1", cwd: dir, trigger: "auto" });
    expect(qa.status).toBe("skipped");
    expect(qa.reason).toBe("no_code_changes");

    // Turn that creates a file inside a new folder → runs, lists that file only.
    await call("verify:turn-start", { cardId: "c1", cwd: dir });
    mkdirSync(path.join(dir, "src", "newfeature"), { recursive: true });
    writeFileSync(path.join(dir, "src", "newfeature", "x.ts"), "export {};\n");
    const created = await call("verify:run", { cardId: "c1", cwd: dir, trigger: "auto" });
    expect(created.status).toBe("passed");
    expect(created.changedFiles).toEqual(["src/newfeature/x.ts"]);

    // Turn that edits the already-dirty file again → runs.
    await call("verify:turn-start", { cardId: "c1", cwd: dir });
    writeFileSync(path.join(dir, "old.ts"), "export const old = 3333;\n");
    const edited = await call("verify:run", { cardId: "c1", cwd: dir, trigger: "auto" });
    expect(edited.status).toBe("passed");
    expect(edited.changedFiles).toEqual(["old.ts"]);
  }, 30_000);
});

describe.skipIf(process.platform === "win32")("verify-runner: PATH of an app opened from Finder", () => {
  it("finds tools only the user's shell knows, even when the shell prints a greeting", async () => {
    const dir = tempDir();
    const bin = tempDir();
    initRepo(dir);
    const script = (name: string, body: string) => {
      writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(path.join(bin, name), 0o755);
    };
    script("only-in-shell", "exit 0");
    script("shell", `echo "Welcome back"; echo "${bin}:/usr/bin:/bin"`);
    const before = { PATH: process.env.PATH, SHELL: process.env.SHELL };
    process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    process.env.SHELL = path.join(bin, "shell");
    forgetLoginPath();
    try {
      const { call } = setup(tempDir());
      await call("verify:set-config", { cwd: dir, commands: ["only-in-shell"], autoRetry: false });
      const run = await call("verify:run", { cwd: dir, trigger: "manual" });
      expect(run.status).toBe("passed");
    } finally {
      Object.assign(process.env, before);
      forgetLoginPath();
    }
  });
});
