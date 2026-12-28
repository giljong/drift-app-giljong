import { it, expect, vi, afterEach } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { gitAction, gitDenied, type GitLevel } from "../src/shared/git-policy";
import { gitGuard } from "../electron/tasks/git-guard";
import { createLocalPty } from "@drift/host-local";
import { gitStanding, normalizeSettings, settingsFor } from "../src/shared/task-core";
import { world } from "./helpers/engine-world";
import { createView } from "../electron/mobile/view";
import type { TasksState } from "../electron/tasks/service";
import { gitSummary } from "../src/renderer/tasks-format";

afterEach(() => { vi.useRealTimers(); });
it("기존 기본값과 프로젝트·업무 상한을 재시작 후에도 유지한다", async () => {
  vi.useFakeTimers();
  expect(normalizeSettings({}).policy.git).toBe("commit");
  const s = normalizeSettings({ policy: { git: "push" }, projects: { "/p": { policy: { git: "edit" } }, "/other": { policy: { git: "merge" } } } });
  expect(settingsFor(normalizeSettings(s), "/other").policy.git).toBe("push");
  const h = world({ settings: s });
  const id = await h.start("수정", { policy: { git: "merge", permission: "auto" } });
  await h.work(id);
  const card = h.w.cards[id]!;
  expect(h.t(id).policy.git).toBe("edit");
  expect(await h.e.askApproval(card, { tool: "Bash", detail: "git commit -m x", risks: [] })).toMatchObject({ allow: false });
  expect(h.e.decisions()).toHaveLength(0);
  expect(h.t(id).events.at(-1)).toMatchObject({ type: "git:blocked", text: "commit" });
  const state = { tasks: [h.t(id)], settings: s, decisions: [], live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
  const mobile = createView(() => state).detail(id, () => "")!.sections.find(k => k.id === "git-policy");
  expect(mobile).toMatchObject({open:true, blocks:[{t:"p",text:gitSummary(h.t(id), gitStanding(s, h.t(id)))},{t:"hint"}]});
  h.e.dispose();
  const restored = world({ state: h.w.saved, settings: s });
  expect(restored.t(id).policy.git).toBe("edit");
});

it("AI 실행 차단에서는 세션을 만들지 않는다", async () => {
  vi.useFakeTimers();
  const h = world({settings:{policy:{git:"stop"}}});
  const id = await h.start();
  expect(h.w.opened).toHaveLength(0);
  expect(h.t(id).status).toBe("blocked");
  h.e.dispose();
});

it("인계하기 전에 강화한 전역 한도를 적용한다", async () => {
  vi.useFakeTimers();
  const settings = normalizeSettings({policy:{git:"push"}});
  const h = world({deps:{settings:() => settings}});
  const id = await h.start();
  expect(h.t(id).policy.git).toBe("push");
  settings.policy.git = "edit";
  expect(await h.e.handoff(id, "codex")).toMatchObject({ok:true});
  await h.settle();
  expect(h.t(id).policy.git).toBe("edit");
  h.e.dispose();
});

it("위임과 다른 AI 인계에도 업무의 더 엄격한 정책을 유지한다", async () => {
  vi.useFakeTimers();
  const h = world({settings:{policy:{git:"push"}}});
  const id = await h.start("수정", {policy:{git:"edit"}});
  await h.work(id);
  await h.call(id, "task_delegate", { tasks: [{goal:"수정", scope:["src"], done_criteria:["완료"], agent:"codex"}] });
  expect(h.t(id + ".1").policy.git).toBe("edit");
  const other = await h.start("별도", {policy:{git:"commit"}});
  expect(await h.e.handoff(other, "codex")).toMatchObject({ok:true});
  await h.settle();
  expect(h.t(other).policy.git).toBe("commit");
  h.e.dispose();
});

it("미등록 작업 트리도 원본의 계정 제한과 Git 상한을 지킨다", async () => {
  vi.useFakeTimers();
  const input = { goal: "업무", cwd: "/new-worktree", main: "/company", project: "/personal" };
  const settings = normalizeSettings({ policy: { git: "push" }, projects: {
    "/personal": { policy: { git: "push" } }, "/company": { policy: { git: "edit" }, allowedAccounts: [] }
  } });
  const h = world({ settings });
  expect(h.e.create(input)).toEqual({ error: "no_auto_profile" });
  expect(h.w.opened).toHaveLength(0);
  h.e.dispose();
  const ok = world({ settings: normalizeSettings({ ...settings, projects: { "/company": { policy: { git: "edit" } } } }) });
  const id = await ok.start(input.goal, input);
  expect(ok.t(id).policy.git).toBe("edit");
  ok.e.dispose();
});

it("로컬 커밋 정책의 실제 래퍼가 원격 브랜치 변경 요청을 실행 전에 거절한다", () => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "Drift 원격 "));
  const vars = gitGuard(cwd, "commit", { PATH: process.env.PATH! }, () => process.execPath);
  const wrapper = path.join(vars.PATH.split(path.delimiter)[0]!, "guard.cjs");
  for (const args of [["gh","pr","update-branch","1"], ["gh","pr","close","1","--delete-branch"], ["glab","mr","close","1"]]) {
    expect(spawnSync(process.execPath, [wrapper, ...args], {cwd, windowsHide:true}).status).toBe(77);
  }
  expect(gitAction("shell", ["gh","pr","view","1"])).toBeUndefined();
});

it.skipIf(process.platform === "win32")("로그인 셸 설정이 PATH를 다시 정렬해도 AI가 실행하는 git은 권한 검사를 거친다", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "Drift shell "));
  // As Homebrew, nvm and path_helper do: their folders go in front.
  for (const f of [".zshenv", ".zshrc", ".zprofile", ".bash_profile"]) writeFileSync(path.join(home, f), 'export PATH="/usr/bin:/bin:$PATH"\n');
  const guard = gitGuard(home, "commit", { PATH: "/usr/bin:/bin" }, () => process.execPath);
  const { ELECTRON_RUN_AS_NODE: _e, ...rest } = process.env;
  const shell = vi.spyOn(process, "env", "get");
  const seen = await Promise.all(["/bin/zsh", "/bin/bash"].filter((s) => existsSync(s)).map((s) => {
    shell.mockReturnValue({ ...rest, SHELL: s });
    // Once by itself, once in the login shell some AIs start for every command.
    const pty = createLocalPty({ cwd: home, env: { ...guard, HOME: home }, command: s === "/bin/zsh" ? `command -v git; ${s} -lc 'command -v git'; ${s} -c 'command -v git'; echo end` : "command -v git; echo end" });
    return new Promise<string>((done) => {
      let out = "";
      pty.onData((d) => { if (/end\r?\n/.test(out += d)) { pty.dispose(); done(out); } });
    });
  }));
  shell.mockRestore();
  const found = seen.flatMap((o) => o.split(/\r?\n/).filter((l) => l.endsWith("/git")));
  expect(found).toHaveLength(seen.length + 2);
  for (const f of found) expect(f).toContain(path.join(home, "git-guard"));
});

it("전송 주소 조회와 실제 전송을 구분하고 뒤따르는 명령도 검사한다", () => {
  const query = "git status --short && git remote get-url --push origin";
  expect(gitAction("Bash", {command:query})).toBeUndefined();
  expect(gitAction("shell", ["git","remote","get-url","--push","origin"])).toBeUndefined();
  expect(gitAction("Bash", {command:query + " && git push --dry-run origin HEAD"})).toBe("push");
  expect(gitAction("shell", ["git","-c","core.hooksPath=/dev/null","status","--short"])).toBeUndefined();
  expect(gitAction("shell", ["git","-c","core.hooksPath=/dev/null","push","origin"])).toBe("protected");
});

it.each([
  ["shell", "gh pr update-branch 1", "request"],
  ["shell", "gh pr close 1 --delete-branch", "protected"],
  ["shell", "git push origin :main", "protected"],
  ["shell", "gh api repos/a/b/git/refs -f sha=HEAD", "protected"],
  ["shell", "gh api repos/a/b/pulls -X POST -f head=branch", "request"],
  ["Bash", "echo ok && git -C '작업 폴더' push origin HEAD", "push"],
  ["Bash", 'powershell -Command "git.exe push"', "push"],
  ["Bash", "git send-pack origin HEAD", "push"],
  ["Bash", "gh pr create --title x", "request"],
  ["shell", "glab mr create", "request"],
  ["shell", "gh pr merge 4", "merge"],
  ["mcp__github__merge_pull_request", "{}", "merge"],
  ["mcp__github__push_files", "{}", "push"],
  ["mcp__gitlab__create_merge_request", "{}", "request"],
  ["bash", "curl -X POST https://api.github.com/repos/org/r/pulls", "request"],
  ["bash", "git push --force-with-lease", "protected"],
  ["bash", "git push origin +HEAD:main", "protected"],
  ["bash", "git -c alias.publish=push publish", "protected"],
] as const)("일반 승인보다 먼저 %s의 %s 제한을 판별한다", (tool, command, action) => {
  expect(gitAction(tool, command)).toBe(action);
  expect(gitDenied("commit", action)).toBe(true);
  expect(gitDenied("push", action)).toBe(action !== "push");
  expect(gitDenied("request", action)).toBe(["merge", "protected"].includes(action));
  expect(gitDenied("merge", action)).toBe(action === "protected");
});

it("실제 임시 저장소의 로컬 커밋과 원격 전송을 분리하고 직접 실행에는 간섭하지 않는다", () => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "Drift 정책 "));
  // spawnSync needs a native executable for the fixture's direct invocation.
  // where git may list an extensionless POSIX launcher before the Windows binary.
  const win = process.platform === "win32";
  const bin = execFileSync(win ? "where.exe" : "which", [win ? "git.exe" : "git"], { encoding: "utf8" }).split(/\r?\n/)[0]!;
  const base = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(cwd, "none"), GIT_TERMINAL_PROMPT: "0" };
  const run = (level: GitLevel | null, args: string[], direct = false) => {
    const vars = level ? gitGuard(cwd, level, { PATH: process.env.PATH! }, n => n === "git" ? bin : null) : undefined;
    const guard = vars && path.join(vars.PATH.split(path.delimiter)[0]!, "guard.cjs");
    const r = spawnSync(guard && !direct ? process.execPath : bin, guard && !direct ? [guard, "git", ...args] : args,
      { cwd, env: { ...base, ...vars }, encoding: "utf8", windowsHide: true, timeout: 8000 });
    if (r.error) throw r.error;
    return r;
  };
  const git = (...args: string[]) => {
    const r = run(null, args);
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  git("init", "--bare", "remote.git");
  git("init", "-b", "work", "local");
  const local = ["-C", "local"];
  git(...local, "config", "user.name", "Drift test");
  git(...local, "config", "user.email", "test@example.invalid");
  git(...local, "remote", "add", "origin", path.join(cwd, "remote.git"));
  writeFileSync(path.join(cwd,"local","demo.txt"), "내용");
  git(...local, "add", "demo.txt");
  const commit = [...local, "commit", "-m", "local"];
  expect(run("edit", commit).status).toBe(77);
  expect(run("edit", commit, true).status).not.toBe(0);
  const done = run("commit", commit);
  expect(done.status, done.stderr).toBe(0);
  const push = [...local, "push", "origin", "HEAD:refs/heads/check"];
  expect(run("commit", [...local, "status", "--short"]).status).toBe(0);
  const url = run("commit", [...local, "remote", "get-url", "--push", "origin"]);
  expect(url.status, url.stderr).toBe(0);
  expect(url.stdout.trim()).toBe(path.join(cwd, "remote.git"));
  expect(run("commit", [...push, "--dry-run"]).status).toBe(77);
  expect(run("commit", push).status).toBe(77);
  if (process.platform === "win32") {
    const env = { ...base, ...gitGuard(cwd, "commit", { PATH: process.env.PATH! }, n => n === "git" ? bin : null) };
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "git -C local push origin HEAD:refs/heads/blocked; exit $LASTEXITCODE"],
      { cwd, env, encoding: "utf8", windowsHide: true, timeout: 8000 });
    expect(r.status, r.stderr).toBe(77);
  }
  expect(run("commit", push, true).status).not.toBe(0);
  expect(git("--git-dir=remote.git", "branch", "--list")).toBe("");
  const ok = run("push", push);
  expect(ok.status, ok.stderr).toBe(0);
  expect(git("--git-dir=remote.git", "rev-parse", "check")).toBe(git(...local, "rev-parse", "HEAD"));
  git(...local, "push", "origin", "HEAD:refs/heads/manual");
}, 30000);
