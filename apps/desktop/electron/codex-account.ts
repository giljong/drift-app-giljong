/**
 * Who is signed in to a Codex folder, on which plan, and what is left of it: asked of the installed `codex` itself
 * (`account/read` and `account/rateLimits/read` of its app server). No conversation is started and no token is read here.
 */
import { spawn } from "node:child_process";
import os from "node:os";
import { cliSpawnArgs } from "./agent-cli";
import { EMAIL_RE, type AccountState } from "../src/shared/task-core";

export type CodexAccount = { email?: string; plan?: string; metered?: true; windows?: NonNullable<AccountState["windows"]> };

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});

export function parseCodexAccount(account: unknown, limits: unknown): CodexAccount {
  const a = obj(obj(account).account);
  const all = obj(limits);
  // The limits of Codex itself; others are of single models.
  const l = obj(obj(all.rateLimitsByLimitId).codex ?? all.rateLimits);
  const windows = [l.primary, l.secondary].flatMap((x) => {
    const w = obj(x);
    if (typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) return [];
    return [{
      name: typeof w.windowDurationMins === "number" ? `${w.windowDurationMins}m` : "",
      usedPercent: Math.max(0, Math.min(100, w.usedPercent)),
      ...(typeof w.resetsAt === "number" && w.resetsAt > 0 ? { resetsAt: w.resetsAt * 1000 } : {}),
    }];
  });
  return {
    ...(typeof a.email === "string" && EMAIL_RE.test(a.email) ? { email: a.email } : {}),
    ...(typeof a.planType === "string" && a.planType !== "unknown" && /^[\w ]{1,40}$/.test(a.planType) ? { plan: a.planType } : {}),
    // A key or a cloud contract: every call is billed.
    ...(typeof a.type === "string" && a.type !== "chatgpt" ? { metered: true as const } : {}),
    ...(windows.length ? { windows } : {}),
  };
}

/** Empty when this version of Codex cannot say it, or does not in time. */
export function readCodexAccount(cli: string, env: NodeJS.ProcessEnv, signal?: AbortSignal, ms = 12_000): Promise<CodexAccount> {
  return new Promise((resolve) => {
    const child = spawn(...cliSpawnArgs(cli, ["app-server"]), { cwd: os.homedir(), env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, signal });
    let buf = "";
    let account: unknown;
    const done = (limits?: unknown): void => {
      clearTimeout(timer);
      child.kill();
      resolve(parseCodexAccount(account, limits));
    };
    const timer = setTimeout(done, ms);
    const send = (m: object): void => void child.stdin.write(`${JSON.stringify(m)}\n`);
    child.on("error", () => done());
    child.on("close", () => done());
    child.stdin.on("error", () => done());
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      buf += chunk;
      for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let m: { id?: number; result?: unknown };
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) {
          send({ method: "initialized" });
          send({ id: 2, method: "account/read", params: {} });
        } else if (m.id === 2) {
          account = m.result;
          send({ id: 3, method: "account/rateLimits/read", params: null });
        } else if (m.id === 3) done(m.result);
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "drift", version: "0" } } });
  }).catch(() => ({})) as Promise<CodexAccount>;
}
