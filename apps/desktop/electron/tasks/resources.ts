/** How busy this computer is, and what the processes of each task use. */
import { execFile } from "node:child_process";
import { readFile, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type Machine = { at: number; cores: number; load1: number; memory: "ok" | "tight" | "critical"; freeMemMb?: number; diskFreeMb?: number };

const MB = 1024 * 1024;
const MIN_DISK_MB = 2048;

/** Output of a system tool; "" when it is missing or fails. */
const ask = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, maxBuffer: 16 * MB, env: { ...process.env, LC_ALL: "C" } }, (err, out) => resolve(err ? "" : out));
  });

/** Where the system has no word for it, by the share that is still free. */
const byShare = (free: number, total: number): Machine["memory"] => (free < total * 0.05 ? "critical" : free < total * 0.12 ? "tight" : "ok");

async function readMemory(): Promise<Pick<Machine, "memory" | "freeMemMb">> {
  if (process.platform === "darwin") {
    // os.freemem() leaves out what macOS gives back at once, so it is always almost 0.
    const level = Number(await ask("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]));
    return { memory: level === 4 ? "critical" : level === 2 ? "tight" : "ok" };
  }
  let free = os.freemem();
  if (process.platform === "linux") {
    const kb = /^MemAvailable:\s+(\d+)/m.exec(await readFile("/proc/meminfo", "utf8").catch(() => ""))?.[1];
    if (kb) free = Number(kb) * 1024;
  }
  return { memory: byShare(free, os.totalmem()), freeMemMb: Math.round(free / MB) };
}

/** Free space where `dir` is, or will be: the nearest folder that exists answers. */
async function readDisk(dir: string): Promise<number | undefined> {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    try {
      const s = await statfs(d);
      return Math.floor((s.bavail * s.bsize) / MB);
    } catch {
      if (path.dirname(d) === d) return undefined;
    }
  }
}

export async function readMachine(dir: string): Promise<Machine> {
  const [memory, diskFreeMb] = await Promise.all([readMemory(), readDisk(dir)]);
  return { at: Date.now(), cores: os.cpus().length || 1, load1: os.loadavg()[0], ...memory, ...(diskFreeMb === undefined ? {} : { diskFreeMb }) };
}

export type Hold = "memory" | "disk" | "cpu";

/**
 * Why the next task should wait. With nothing running only a full disk counts:
 * the load is somebody else's then, and waiting for it could last forever.
 */
export function shouldHold(m: Machine, running: number): Hold | null {
  if (m.diskFreeMb !== undefined && m.diskFreeMb < MIN_DISK_MB) return "disk";
  if (running < 1) return null;
  if (m.memory === "critical" || (m.memory === "tight" && running >= 2)) return "memory";
  return m.load1 > m.cores * 2 ? "cpu" : null;
}

export type Use = { cpu: number; memMb: number; processes: number };

/** `ps -axo pid=,ppid=,%cpu=,rss=` (rss in KB). */
export function parsePs(out: string): Map<number, { ppid: number; cpu: number; memMb: number }> {
  const table = new Map<number, { ppid: number; cpu: number; memMb: number }>();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+(?:[.,]\d+)?)\s+(\d+)\s*$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), cpu: Number(m[3].replace(",", ".")), memMb: Number(m[4]) / 1024 });
  }
  return table;
}

/** The roots and everything below them, each process once. */
export function treeUse(roots: number[], table: ReturnType<typeof parsePs>): Use {
  const children = new Map<number, number[]>();
  for (const [pid, p] of table) {
    const list = children.get(p.ppid);
    if (list) list.push(pid);
    else children.set(p.ppid, [pid]);
  }
  const seen = new Set<number>();
  const todo = [...roots];
  let cpu = 0;
  let memMb = 0;
  while (todo.length) {
    const pid = todo.pop()!;
    const p = table.get(pid);
    if (!p || seen.has(pid)) continue;
    seen.add(pid);
    cpu += p.cpu;
    memMb += p.memMb;
    todo.push(...(children.get(pid) ?? []));
  }
  return { cpu: Math.round(cpu * 10) / 10, memMb: Math.round(memMb), processes: seen.size };
}

/** One `ps` for all groups. Windows has no such answer: nothing there. */
export async function readTreeUse(groups: Record<string, number[]>): Promise<Record<string, Use>> {
  if (process.platform === "win32" || !Object.keys(groups).length) return {};
  const table = parsePs(await ask("ps", ["-axo", "pid=,ppid=,%cpu=,rss="]));
  if (!table.size) return {};
  return Object.fromEntries(Object.entries(groups).map(([id, roots]) => [id, treeUse(roots, table)]));
}
