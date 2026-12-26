/**
 * The git to call. On a Mac `/usr/bin/git` is only a stand-in that looks up the chosen developer tools and starts
 * the git in there: 15 ms for each call, several times what git itself takes, and Drift makes hundreds of them.
 * The same git is called directly; one that the user put before it in PATH stays the one that is used.
 */
import { existsSync, readlinkSync } from "node:fs";
import path from "node:path";

const STAND_IN = "/usr/bin/git";

export function gitBin(env: Record<string, string | undefined> = process.env, chosen = "/var/db/xcode_select_link"): string {
  if (process.platform !== "darwin" || env.DEVELOPER_DIR) return "git";
  // Asked every time, which takes a fraction of a millisecond: a git may be installed before it, or the tools changed.
  if ((env.PATH ?? "").split(":").map((d) => path.join(d || ".", "git")).find((f) => existsSync(f)) !== STAND_IN) return "git";
  try {
    const real = path.join(readlinkSync(chosen), "usr/bin/git");
    return existsSync(real) ? real : "git";
  } catch {
    return "git";
  }
}
