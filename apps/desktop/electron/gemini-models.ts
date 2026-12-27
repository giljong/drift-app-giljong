import { execFile } from "node:child_process";
import os from "node:os";
import { localShellEnv } from "@drift/host-local";
import { cliSpawnArgs, detectAgentCli } from "./agent-cli";
import { parseGeminiModels, type GeminiModelOption } from "../src/shared/gemini-models";

/** Ask the installed `gemini` which models it offers (no prompt, so no tokens). */
export function queryGeminiModels(timeoutMs = 30_000): Promise<GeminiModelOption[]> {
  const env = localShellEnv();
  const cli = detectAgentCli("gemini", env);
  if (!cli.ok) return Promise.resolve([]);
  return new Promise((resolve) => {
    const child = execFile(
      ...cliSpawnArgs(cli.path, ["models", "list", "-o", "json"]),
      { cwd: os.homedir(), env, timeout: timeoutMs, windowsHide: true },
      (err, stdout) => resolve(err ? [] : parseGeminiModels(stdout))
    );
    child.stdin?.end();
  });
}
