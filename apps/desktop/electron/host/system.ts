/** What a host finds out about the computer it is on. Only reads: what needs an administrator is told to the user as a command. */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const run = (file: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) => execFile(file, args, { timeout: 8000, encoding: "utf8" }, (err, out) => resolve(err ? null : out.trim())));

export const isWsl = (): boolean => {
  if (process.platform !== "linux") return false;
  try { return /microsoft/i.test(readFileSync("/proc/version", "utf8")); } catch { return false; }
};
/** Only root has both; a container without a user database throws. */
export const isRoot = (): boolean => process.getuid?.() === 0;
const userName = (): string => { try { return os.userInfo().username; } catch { return String(process.getuid?.() ?? ""); } };

/** Folders where work is slow or files change behind its back. */
export function foreignDisk(dir: string): "windows" | "network" | null {
  if (process.platform !== "linux") return null;
  if (isWsl() && /^\/mnt\/[a-z](\/|$)/i.test(path.resolve(dir))) return "windows";
  try {
    // The longest mount point that holds it says what it lies on.
    const mounts = readFileSync("/proc/mounts", "utf8").split("\n").map((l) => l.split(" ")).filter((m) => m.length > 2).map((m) => ({ at: m[1]!.replace(/\\040/g, " "), type: m[2]! }));
    const at = path.resolve(dir);
    const on = mounts.filter((m) => at === m.at || at.startsWith(m.at.endsWith("/") ? m.at : `${m.at}/`)).sort((a, b) => b.at.length - a.at.length)[0];
    return on && /^(nfs|cifs|smb|9p|fuse\.sshfs|drvfs|vboxsf|fuse\.vmhgfs|virtiofs)/.test(on.type) ? (on.type === "drvfs" ? "windows" : "network") : null;
  } catch {
    return null;
  }
}

/** Whether work goes on after the last connection. Only what was really found out counts as "yes". */
export async function staysOn(underSystemd: boolean): Promise<"yes" | "no" | "unknown"> {
  if (process.platform !== "linux") return "unknown";
  // Windows ends the whole system when it finds nothing to do in it.
  if (isWsl()) return "no";
  if (!existsSync("/run/systemd/system")) return "yes";
  if (underSystemd) {
    const linger = await run("loginctl", ["show-user", userName(), "-p", "Linger"]);
    return linger === null ? "unknown" : /=yes$/.test(linger) ? "yes" : "no";
  }
  const kills = await run("loginctl", ["show-session", "-p", "KillUserProcesses"]);
  return kills === null ? "unknown" : /=no$/.test(kills) ? "yes" : /=yes$/.test(kills) ? "no" : "unknown";
}

export type SystemCheck = {
  os: string; arch: string; node: string; user: string; root: boolean; wsl: boolean; home: string;
  git: string | null; systemd: boolean; linger: boolean | null;
  memory: { total: number; free: number }; disk: { total: number; free: number } | null;
  dataOn: "windows" | "network" | null;
};
export async function checkSystem(dataDir: string): Promise<SystemCheck> {
  let name = `${os.type()} ${os.release()}`;
  try { name = /^PRETTY_NAME="?([^"\n]*)/m.exec(readFileSync("/etc/os-release", "utf8"))?.[1] ?? name; } catch { /* not a Linux */ }
  const systemd = existsSync("/run/systemd/system") && (await run("systemctl", ["--user", "show", "-p", "Version"])) !== null;
  const linger = systemd ? await run("loginctl", ["show-user", userName(), "-p", "Linger"]) : null;
  let disk: SystemCheck["disk"] = null;
  try { const s = statfsSync(existsSync(dataDir) ? dataDir : os.homedir()); disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } catch { /* not known */ }
  return {
    os: name, arch: process.arch, node: process.versions.node, user: userName(), root: isRoot(), wsl: isWsl(), home: os.homedir(),
    git: (await run("git", ["--version"]))?.replace(/^git version /, "") ?? null, systemd, linger: linger === null ? null : /=yes$/.test(linger),
    memory: { total: os.totalmem(), free: os.freemem() }, disk, dataOn: foreignDisk(dataDir),
  };
}

// ── the service of the user ──────────────────────────────────────────

export const UNIT = "drift-host.service";
const quoteUnit = (s: string): string => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
export const unitText = (node: string, script: string, dataDir: string): string => `[Unit]
Description=Drift host

[Service]
ExecStart=${[node, "--disable-warning=ExperimentalWarning", script, "serve", "--data", dataDir].map(quoteUnit).join(" ")}
Environment=DRIFT_HOST_UNIT=1
Restart=on-failure
RestartSec=2
# Another one runs already, or it must not run like this: trying again changes nothing.
RestartPreventExitStatus=3 4
KillMode=control-group
TimeoutStopSec=15

[Install]
WantedBy=default.target
`;
export const unitFile = (): string => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user", UNIT);
export const systemctl = (...args: string[]): Promise<string | null> => run("systemctl", ["--user", ...args]);
