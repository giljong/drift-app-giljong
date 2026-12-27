import { spawn } from "node:child_process";
import { cliSpawnArgs } from "./agent-cli";

/**
 * May this Codex session ask Drift for its approvals? Codex runs a hook only after the user has
 * trusted it in Codex itself, and stops at a screen of its own for one that is not. So Codex is asked
 * first (its app server's `hooks/list`, `config/read`), and nothing is passed that it would not run.
 * No answer, an older version, approvals the user has given to Codex's own reviewer: no.
 */
export function mayAskDrift(cli: string, hook: string, cwd: string, env: NodeJS.ProcessEnv, ms = 5000): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(...cliSpawnArgs(cli, ["-c", hook, "app-server"]), { cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let over = false;
    const done = (yes: boolean): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      child.kill();
      resolve(yes);
    };
    const timer = setTimeout(() => done(false), ms);
    const say = (o: object): void => void child.stdin.write(`${JSON.stringify(o)}\n`);
    const got: { hooks?: unknown; config?: unknown } = {};
    let rest = "";
    child.on("error", () => done(false));
    child.on("close", () => done(false));
    child.stdin.on("error", () => done(false));
    child.stdout.on("data", (d) => {
      const lines = (rest + String(d)).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        let m: { id?: number; result?: unknown };
        try {
          m = JSON.parse(line) as typeof m;
        } catch {
          continue;
        }
        if (m.id === 1) {
          say({ method: "initialized" });
          say({ id: 2, method: "hooks/list", params: { cwds: [cwd] } });
          say({ id: 3, method: "config/read", params: { includeLayers: false, cwd } });
        }
        if (m.id === 2) got.hooks = m.result ?? null;
        if (m.id === 3) got.config = m.result ?? null;
        if (got.hooks !== undefined && got.config !== undefined) done(trusted(got.hooks) && userApproves(got.config));
      }
    });
    say({ id: 1, method: "initialize", params: { clientInfo: { name: "drift", title: "Drift", version: "1" } } });
  });
}

type Row = Record<string, unknown>;
export function trusted(result: unknown): boolean {
  const data = (result as { data?: Array<{ hooks?: Row[] }> } | null)?.data;
  const ours = (Array.isArray(data) ? data : []).flatMap((e) => e.hooks ?? []).filter((h) => h.source === "sessionFlags");
  return ours.length > 0 && ours.every((h) => h.eventName === "permissionRequest" && h.enabled === true && (h.trustStatus === "trusted" || h.trustStatus === "managed"));
}
/** A hook comes before Codex's own reviewer: it would ask the user for what they have handed over. */
export function userApproves(result: unknown): boolean {
  const c = (result as { config?: Row } | null)?.config;
  return Boolean(c) && (c!.approvals_reviewer == null || c!.approvals_reviewer === "user");
}
