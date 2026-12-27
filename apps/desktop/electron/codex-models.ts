import { spawn } from "node:child_process";
import os from "node:os";
import { localShellEnv } from "@drift/host-local";
import { cliSpawnArgs, detectAgentCli } from "./agent-cli";
import { parseCodexModels, type CodexModel } from "../src/shared/codex-models";

/**
 * Ask the installed `codex` which models this account can use (`model/list` of
 * its app server). No conversation is started, so no tokens are used.
 */
export function queryCodexModels(timeoutMs = 15_000): Promise<CodexModel[]> {
  const env = localShellEnv();
  const cli = detectAgentCli("codex", env);
  if (!cli.ok) return Promise.resolve([]);
  return new Promise((resolve) => {
    const child = spawn(...cliSpawnArgs(cli.path, ["app-server"]), {
      cwd: os.homedir(),
      env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let buf = "";
    const finish = (models: CodexModel[]) => {
      clearTimeout(timer);
      child.kill();
      resolve(models);
    };
    const timer = setTimeout(() => finish([]), timeoutMs);
    const send = (msg: object) => child.stdin.write(`${JSON.stringify(msg)}\n`);

    child.on("error", () => finish([]));
    child.on("close", () => finish([]));
    child.stdin.on("error", () => finish([]));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg: { id?: number; result?: unknown };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          send({ method: "initialized" });
          send({ id: 2, method: "model/list", params: { includeHidden: true } });
        } else if (msg.id === 2) {
          finish(parseCodexModels(msg.result));
        }
      }
    });
    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "drift", version: "0" } },
    });
  });
}
