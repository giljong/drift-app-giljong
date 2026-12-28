import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLogin, type AiTool, type KnownAgent, type LoginState } from "../../src/shared/support";
import { CLI_AGENTS, type TaskAgent } from "../../src/shared/task-core";
import { cliSpawnArgs, cursorScripts } from "../agent-cli";
import { cursorInstall } from "../cursor-cli";
import { ownCliPath } from "../cli-paths";

type Answer = { code: number | null; text: string };

/** Output of a short command of an installed tool. */
export function answerOf(cli: string, args: string[], env: NodeJS.ProcessEnv, ms = 12_000, signal?: AbortSignal, capture = true,
  interact?: (chunk: string, write: (value: string) => boolean) => void): Promise<Answer> {
  return new Promise<Answer>((resolve) => {
    let text = "";
    const child = spawn(...cliSpawnArgs(cli, args), { cwd: os.homedir(), env, stdio: [interact ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true, signal });
    const timer = setTimeout(() => { child.kill(); done(null); }, ms);
    const done = (code: number | null): void => { clearTimeout(timer); resolve({ code, text: code === null ? "" : text }); };
    child.stdin?.on("error", () => done(null));
    const collect = (d: string) => {
      if (capture && /application control policy has blocked|응용 프로그램 제어 정책.*차단/i.test(d)) text = "Application Control policy has blocked this file";
      else if (capture && text.length < 65536) text += d.slice(0, 65536 - text.length);
      interact?.(d, value => !!child.stdin?.writable && child.stdin.write(value + "\n"));
    };
    child.stdout!.setEncoding("utf8").on("data", collect);
    child.stderr!.setEncoding("utf8").on("data", collect);
    child.on("error", () => done(null));
    child.on("close", done);
  }).catch(() => ({ code: null, text: "" }));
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

export async function loginOf(agent: TaskAgent, cli: string, env: NodeJS.ProcessEnv): Promise<LoginState> {
  // 후속 CLI에서 status는 첫 지시가 될 수 있다.
  if (agent === "cursor") {
    const help = await answerOf(cli, ["--help"], env);
    if (help.code !== 0 || !/^\s*status(?:\s|$)/im.test(help.text)) return "unknown";
  }
  const args = STATUS[agent];
  if (args) {
    const r = await answerOf(cli, args, env);
    return loginStatus(agent, r);
  }
  // Works without a sign-in too, with keys or free models: it says itself when one is missing.
  if (agent !== "gemini") return "unknown";
  // Gemini has no status command; its sign-in leaves this file. A key may also come from elsewhere.
  return existsSync(path.join(os.homedir(), ".gemini", "oauth_creds.json")) || env.GEMINI_API_KEY ? "in" : "unknown";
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
          return { agent, installed: false, blocked: found.blocked, login: "unknown", version: "",
            successor: { path: found.successor, version: v.code === 0 ? versionOf(v.text) : "" } };
        }
        if (found.blocked || ownCliPath(agent)) return { agent, installed: false, blocked: true, login: "unknown", version: "" };
      }
      if (!cli) return { agent, installed: false, version: "", login: "unknown" };
      const [v, login] = await Promise.all([answerOf(cli, ["--version"], env()), loginOf(agent, cli, env())]);
      const at = { path: cli, ...(ownCliPath(agent) === cli ? { own: true } : {}) };
      if (v.code !== 0) return { agent, installed: false, blocked: true, version: "", login: "unknown", ...at };
      return { agent, installed: true, version: versionOf(v.text), login, ...at };
    })
  );
}
