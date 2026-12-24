import { spawn } from "node:child_process";
import path from "node:path";
import { readProcessCwds } from "@drift/host-local";

/** `lsof -Fpn` of listening sockets: process → ports. */
export function parseListeners(out: string): Map<number, number[]> {
  const found = new Map<number, number[]>();
  let pid = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    const port = line.startsWith("n") && pid ? Number(/:(\d+)$/.exec(line)?.[1]) : 0;
    if (port && !found.get(pid)?.includes(port)) found.set(pid, [...(found.get(pid) ?? []), port]);
  }
  return found;
}

const inside = (dir: string, file: string): boolean => { const r = path.relative(dir, file); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };

/**
 * Servers that programs started in one of these folders are listening on. Only the user's own
 * processes are looked at, when the user asks. Windows does not tell a process's folder: nothing there.
 */
export async function devServers(dirs: string[]): Promise<number[]> {
  if (process.platform === "win32") return [];
  const out = await new Promise<string>((resolve) => {
    let text = "";
    const child = spawn("lsof", ["-nP", "-a", "-u", String(process.getuid?.() ?? ""), "-iTCP", "-sTCP:LISTEN", "-Fpn"], { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => child.kill(), 5000);
    child.stdout.on("data", (d) => (text += d));
    child.on("error", () => resolve(""));
    child.on("close", () => { clearTimeout(timer); resolve(text); });
  });
  const listeners = parseListeners(out);
  const cwds = await readProcessCwds([...listeners.keys()]);
  const ports = [...listeners].filter(([pid]) => { const c = cwds.get(pid); return c && dirs.some((d) => inside(d, c)); }).flatMap(([, p]) => p);
  return [...new Set(ports)].sort((a, b) => a - b);
}
