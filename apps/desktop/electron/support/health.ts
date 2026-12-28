import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLogin, type AiTool, type KnownAgent, type LoginState } from "../../src/shared/support";
import { CLI_AGENTS, type TaskAgent } from "../../src/shared/task-core";
import { cliSpawnArgs } from "../agent-cli";
import { ownCliPath } from "../cli-paths";

type Answer = { code: number | null; text: string };

/** Output of a short command of an installed tool. */
export function answerOf(cli: string, args: string[], env: NodeJS.ProcessEnv, ms = 12_000, signal?: AbortSignal, capture = true): Promise<Answer> {
  return new Promise((resolve) => {
    let text = "";
    const child = spawn(...cliSpawnArgs(cli, args), { cwd: os.homedir(), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, signal });
    const timer = setTimeout(() => { child.kill(); done(null); }, ms);
    const done = (code: number | null): void => { clearTimeout(timer); resolve({ code, text }); };
    const collect = (d: string) => { if (capture && text.length < 65536) text += d; };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    child.on("error", () => done(null));
    child.on("close", done);
  });
}

const STATUS: Partial<Record<TaskAgent, string[]>> = { claude: ["auth", "status"], codex: ["login", "status"], cursor: ["status"] };

export async function loginOf(agent: TaskAgent, cli: string, env: NodeJS.ProcessEnv): Promise<LoginState> {
  const args = STATUS[agent];
  if (args) {
    const r = await answerOf(cli, args, env);
    return readLogin(agent, r.code, r.text);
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
      if (!cli) return { agent, installed: false, version: "", login: "unknown" };
      const [v, login] = await Promise.all([answerOf(cli, ["--version"], env()), loginOf(agent, cli, env())]);
      const at = { path: cli, ...(ownCliPath(agent) === cli ? { own: true } : {}) };
      if (v.code !== 0) return { agent, installed: false, blocked: true, version: "", login: "unknown", ...at };
      return { agent, installed: true, version: versionOf(v.text), login, ...at };
    })
  );
}
