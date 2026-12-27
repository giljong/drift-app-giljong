import { execFile } from "node:child_process";

/** The token the GitHub CLI is signed in with. It goes from there into a request header and nowhere else. */
export function ghToken(cli: string | null, host: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  if (!cli || !/^[\w.-]+$/.test(host) || host.startsWith("-")) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(cli, ["auth", "token", "--hostname", host], { windowsHide: true, timeout: 10_000, env: { ...env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } }, (err, out) => {
      const token = String(out ?? "").trim();
      resolve(!err && /^[\x21-\x7e]+$/.test(token) ? token : null);
    });
  });
}
