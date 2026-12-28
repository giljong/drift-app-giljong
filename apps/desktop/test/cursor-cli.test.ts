import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { buildAgentCommand, cursorPluginFiles, detectAgentCli, hookSessionId, resumableSessionId } from "../electron/agent-cli";
import { setCliPaths } from "../electron/cli-paths";
import { cursorFlags, cursorInstall, cursorStatus, CURSOR_POLICY_RELAY } from "../electron/cursor-cli";
import { aiTools, loginStatus } from "../electron/support/health";
import { buildTaskLaunch } from "../electron/tasks/launch";
import { gitAction, gitDenied } from "../src/shared/git-policy";

describe("Cursor 실행 경계", () => {
  it("첫 지시가 옵션처럼 생겨도 승인 우회 옵션으로 전달하지 않는다", () => {
    const command = buildAgentCommand({ agent: "cursor", cliPath: "cursor-agent", hookCommand: "", initialPrompt: "--force" });
    expect(command).toContain(" -- '--force'");
  });

  it("유효하지 않은 세션 값 뒤의 대화 번호로 재개한다", () => {
    const id = "01a2a0cb-f88f-7361-8c7d-46479b226c1d";
    expect(hookSessionId({ session_id: "", conversation_id: id })).toBe(id);
  });

  it("색상 코드가 섞인 로그아웃을 로그인으로 오인하지 않는다", () => {
    expect(loginStatus("cursor", { code: 0, text: "Not \x1b[31mlogged in" })).toBe("out");
  });

  it("직접 지정한 폴더를 실행 파일로 반환하지 않는다", () => {
    setCliPaths({ cursor: process.cwd() });
    try {
      expect(detectAgentCli("cursor", {}).ok).toBe(false);
    } finally { setCliPaths({}); }
  });
});

describe("설치 경로 구분", () => {
  const home = path.resolve("모의 사용자");
  const bin = path.join(home, ".local", "bin");
  const env = { LOCALAPPDATA: home, PATH: bin };
  const exe = (name: string) => path.join(bin, name + (process.platform === "win32" ? ".exe" : ""));
  it("후속 CLI를 기존 로그인·업무 경로로 자동 연결하지 않는다", () => {
    const files = [exe("grok"), exe("cursor"), exe("grok-build")];
    const detect = () => cursorInstall(env, null, () => [], home, p => files.includes(p));
    expect(detect().successor).toBe(exe("grok"));
    expect(detect().cli).toBeUndefined();
    files.push(exe("cursor-agent"));
    expect(detect().cli).toBe(exe("cursor-agent"));
    expect(cursorInstall(env, exe("cursor"), () => [], home, () => true).cli).toBeUndefined();
  });
  it.runIf(process.platform === "win32")("불완전한 최신 설치는 건너뛰고 읽기 거부를 구별한다", () => {
    const script = path.join(home, "이전", "index.js");
    const files = [script, path.join(home, "이전", "node.exe"), path.join(home, "최신", "index.js")];
    expect(cursorInstall(env, null, () => [files[2]!, script], home, p => files.includes(p)).cli).toBe(script);
    expect(cursorInstall(env, null, (_, denied) => { denied(); return []; }, home, () => false).blocked).toBe(true);
  });
});

const mock = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(), spawn: mock.spawn,
}));

describe("모의 Cursor CLI", () => {
  it.each([true, false])("상태 명령이 도움말에 있을 때만 로그인 상태를 읽는다 (%s)", async supported => {
    mock.spawn.mockReset().mockImplementation((_file, args) => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      queueMicrotask(() => {
        child.stdout.end(args[0] === "--help" ? (supported ? "  status  계정 상태" : "  models") :
          args[0] === "--version" ? "Cursor 2026.10.01-abc" : "Logged in");
        child.emit("close", 0);
      });
      return child;
    });
    const tools = await aiTools(a => a === "cursor" ? "cursor-agent" : null, () => ({}));
    expect(tools.find(t => t.agent === "cursor")).toMatchObject({ installed: true, version: "2026.10.01-abc", login: supported ? "in" : "unknown" });
    expect(mock.spawn.mock.calls.map(c => c[1][0])).toEqual(["--version", "--help", ...(supported ? ["status"] : [])]);
  });

  it("추가 지시 후 오류와 중단을 완료로 바꾸지 않는다", () => {
    const id = "01a2a0cb-f88f-7361-8c7d-46479b226c1d";
    expect(cursorStatus("sessionStart", {})).toBe("idle");
    expect(cursorStatus("stop", { status: "completed" })).toBe("done");
    expect(resumableSessionId(cursorStatus("beforeSubmitPrompt", {}, "done"), { conversation_id: id })).toBe(id);
    for (const status of ["aborted", "error", undefined]) {
      expect(cursorStatus("stop", { status })).toBe("error");
      expect(cursorStatus("sessionEnd", {}, "error")).toBe("error");
    }
    expect(cursorStatus("sessionEnd", {}, "running")).toBe("idle");
  });

  it("선택 모델을 전달하고 미지원 자동 검토를 구분한다", () => {
    const spec = { agent: "cursor", profile: { model: "선택모델" }, permission: "auto", addDirs: [], readDirs: [] } as unknown as Parameters<typeof buildTaskLaunch>[0];
    const launch = buildTaskLaunch(spec, "모의주소");
    expect(launch.args).toEqual(["--model", "선택모델", "--auto-review"]);
    expect(cursorFlags("--model --plugin-dir", launch.args)).toEqual(["--auto-review"]);
    expect(buildTaskLaunch({ ...spec, permission: "edits" }, "모의주소").args).toEqual(["--model", "선택모델"]);
  });

  it.each(["git push", "git status", "응답 누락"])("실행 전 정책 결과를 기다린다 (%s)", command => {
    const files = cursorPluginFiles("일반", undefined, "정책");
    expect(JSON.parse(files["hooks/hooks.json"]!).hooks.preToolUse[0].command).toBe("정책");
    const stdin = new EventEmitter(), res = new PassThrough(), exit = vi.fn(), log = vi.fn();
    const req = Object.assign(new EventEmitter(), { end: vi.fn() });
    let respond!: () => void;
    runInNewContext(CURSOR_POLICY_RELAY, {
      process: { env: { DRIFT_HOOK_PORT: "1", DRIFT_CARD_ID: "모의" }, stdin: { setEncoding: () => stdin }, exit, on: vi.fn() },
      console: { log }, setTimeout: () => ({ unref() {} }),
      require: () => ({ request: (_: unknown, cb: (r: unknown) => void) => {
        respond = () => cb(Object.assign(res, { statusCode: 200 }));
        return req;
      } }),
    });
    stdin.emit("data", JSON.stringify({ hook_event_name: "preToolUse", tool_name: "Shell", tool_input: { command } }));
    stdin.emit("end");
    expect(log).not.toHaveBeenCalled();
    const raw = JSON.parse(req.end.mock.calls[0]![0]);
    const action = gitAction(raw.tool_name, raw.tool_input);
    respond();
    res.emit("data", JSON.stringify(command === "응답 누락" ? {} : { cursorChecked: !action || !gitDenied("edit", action) }));
    res.emit("end");
    if (command === "git status") expect(log).toHaveBeenCalledWith('{"permission":"allow"}');
    else expect(exit).toHaveBeenCalledWith(2);
  });
});
