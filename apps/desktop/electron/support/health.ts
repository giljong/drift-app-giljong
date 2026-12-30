import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLogin, type AiTool, type CliIssue, type KnownAgent, type LoginState } from "../../src/shared/support";
import { CLI_AGENTS, type TaskAgent } from "../../src/shared/task-core";
import { cliSpawnArgs, cursorScripts } from "../agent-cli";
import { cursorFlags, cursorInstall } from "../cursor-cli";
import { ownCliPath } from "../cli-paths";

type Answer = { code: number | null; text: string; issue?: CliIssue };

function failure(stderr: string, errno?: string): CliIssue {
  if (errno === "ENOENT") return "missing";
  if (/application control policy has blocked|(?:응용 프로그램|애플리케이션|앱) 제어 정책.*차단/i.test(stderr)) return "policy";
  if (errno === "EACCES" || errno === "EPERM" || /permission denied|access is denied|액세스가 거부/i.test(stderr)) return "access";
  if (/failed to load native binding|ERR_DLOPEN_FAILED|cannot find module|MODULE_NOT_FOUND|node-loader:/i.test(stderr)) return "module";
  if (/unknown option|unsupported (?:cli )?version|unrecognized option/i.test(stderr)) return "unsupported";
  return "process";
}

/** Output of a short command of an installed tool. */
export function answerOf(cli: string, args: string[], env: NodeJS.ProcessEnv, ms = 12_000, signal?: AbortSignal, capture = true,
  interact?: (chunk: string, write: (value: string) => boolean) => void): Promise<Answer> {
  return new Promise<Answer>((resolve) => {
    let text = "";
    const child = spawn(...cliSpawnArgs(cli, args), { cwd: os.homedir(), env, stdio: [interact ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true, signal });
    // Node may print a whole minified source line before the actual error.
    let tail = "";
    const timer = setTimeout(() => { done(null, "timeout"); child.kill(); }, ms);
    const done = (code: number | null, issue?: CliIssue): void => {
      clearTimeout(timer);
      resolve({ code, text: code === null ? "" : text, ...(issue ? { issue } : {}) });
    };
    child.stdin?.on("error", () => done(null));
    const collect = (d: string) => {
      if (capture && text.length < 65536) text += d.slice(0, 65536 - text.length);
      interact?.(d, value => !!child.stdin?.writable && child.stdin.write(value + "\n"));
    };
    child.stdout!.setEncoding("utf8").on("data", collect);
    child.stderr!.setEncoding("utf8").on("data", (d: string) => {
      if (capture) tail = (tail + d).slice(-16384);
      collect(d);
    });
    child.on("error", (e: NodeJS.ErrnoException) => done(null, failure("", e.code)));
    child.on("close", code => done(code, code === 0 ? undefined : failure(tail || text)));
  }).catch((e: NodeJS.ErrnoException) => ({ code: null, text: "", issue: failure("", e.code) }));
}

const STATUS: Partial<Record<TaskAgent, string[]>> = { claude: ["auth", "status"], codex: ["login", "status"], cursor: ["status"] };

/** 종료 전 일부 출력이나 오류 메시지를 로그인 상태로 사용하지 않는다. */
export function loginStatus(agent: TaskAgent, { code, text }: Answer): LoginState {
  if (code !== 0 && code !== 1) return "unknown";
  if (agent !== "claude") return readLogin(agent, code, text);
  // 이전 버전은 JSON 앞뒤에 진단 문구를 함께 출력한다.
  try {
    const data = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    if (data.loggedIn === false) return "out";
    if (data.loggedIn === true && code === 0) return "in";
  } catch { /* 불완전한 응답 */ }
  return "unknown";
}

type AccountCheck = Pick<AiTool, "login" | "issue" | "exitCode">;

async function checkAccount(agent: TaskAgent, cli: string, env: NodeJS.ProcessEnv, checkedHelp?: Answer): Promise<AccountCheck> {
  // 후속 CLI에서 status는 첫 지시가 될 수 있다.
  if (agent === "cursor") {
    const help = checkedHelp ?? await answerOf(cli, ["--help"], env);
    if (help.code !== 0 || !/^\s*status(?:\|[\w-]+)*(?:\s|$)/im.test(help.text)) return { login: "unknown" };
  }
  const args = STATUS[agent];
  if (args) {
    const r = await answerOf(cli, args, env);
    // Some CLIs return 1 for a normal signed-out response. A specific
    // execution failure takes precedence over any partial login text.
    const login = loginStatus(agent, r);
    if (r.code === 0 || (login === "out" && r.issue === "process")) return { login };
    return { login: "unknown", issue: r.issue ?? "process", ...(r.code ? { exitCode: r.code } : {}) };
  }
  // Works without a sign-in too, with keys or free models: it says itself when one is missing.
  if (agent !== "gemini") return { login: "unknown" };
  // Gemini has no status command; its sign-in leaves this file. A key may also come from elsewhere.
  return { login: existsSync(path.join(os.homedir(), ".gemini", "oauth_creds.json")) || env.GEMINI_API_KEY ? "in" : "unknown" };
}

export async function loginOf(agent: TaskAgent, cli: string, env: NodeJS.ProcessEnv): Promise<LoginState> {
  return (await checkAccount(agent, cli, env)).login;
}

export const versionOf = (text: string): string => /\d+(\.\d+)+[\w.-]*/.exec(text)?.[0] ?? "";

export function aiTools(find: (agent: KnownAgent) => string | null, env: () => NodeJS.ProcessEnv): Promise<AiTool[]> {
  return Promise.all(
    CLI_AGENTS.map(async (agent): Promise<AiTool> => {
      const cli = find(agent);
      if (!cli && agent === "cursor") {
        const e = env();
        const found = cursorInstall(e, ownCliPath(agent), cursorScripts);
        if (found.successor) {
          const v = await answerOf(found.successor, ["--version"], e);
          return { agent, installed: false, detected: false, blocked: found.blocked, login: "unknown", version: "", issue: found.blocked ? "access" : "missing",
            successor: { path: found.successor, version: v.code === 0 ? versionOf(v.text) : "" } };
        }
        if (found.blocked || ownCliPath(agent)) return { agent, installed: false, detected: false, blocked: true, issue: found.blocked ? "access" : "missing", login: "unknown", version: "" };
      }
      if (!cli) return { agent, installed: false, detected: false, issue: "missing", version: "", login: "unknown" };
      const at = { detected: true, path: cli, ...(ownCliPath(agent) === cli ? { own: true } : {}) };
      const failed = (r: Answer, version = ""): AiTool => ({
        agent, installed: false, blocked: true, version, login: "unknown", ...at,
        issue: r.issue ?? "process", ...(r.code ? { exitCode: r.code } : {}),
      });
      const e = env();
      const v = await answerOf(cli, ["--version"], e);
      if (v.code !== 0) return failed(v);
      const version = versionOf(v.text);
      const help = agent === "cursor" ? await answerOf(cli, ["--help"], e) : undefined;
      if (help && help.code !== 0) return failed(help, version);
      if (help && (!version || cursorFlags(help.text, ["--plugin-dir"]).length))
        return failed({ ...help, issue: "unsupported" }, version);
      return { agent, installed: true, version, ...await checkAccount(agent, cli, e, help), ...at };
    })
  );
}
