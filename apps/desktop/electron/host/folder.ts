/** The data folder of a host: used by one process at a time, and what is known about the run before. */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

export type Before = { ended: "stopped" | "crashed" | "rebooted"; at: number };
type RunFile = { host: string; run: string; boot: string; pid: number; startedAt: number; seenAt: number; stoppedAt?: number };

/** Another one after each start of the computer. Without one the time it was started is close enough. */
function bootId(): string {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return `t${Math.round((Date.now() / 1000 - os.uptime()) / 60)}`;
  }
}
const sameBoot = (a: string, b: string): boolean => a === b || (a[0] === "t" && b[0] === "t" && Math.abs(Number(a.slice(1)) - Number(b.slice(1))) <= 2);

/**
 * The lock belongs to the process and is given back by the system however it ends: a kill leaves nothing behind that
 * would have to be judged or removed. `null`: another process uses the folder.
 */
export async function lockFolder(dir: string): Promise<{ release: () => void } | null> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const { DatabaseSync } = await import("node:sqlite");
  // Two that start in the same moment can each find the other's first step in the way: one more look tells who has it.
  for (let i = 0; i < 6; i++) {
    const db = new DatabaseSync(path.join(dir, "lock.db"));
    try {
      db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      return { release: () => db.close() };
    } catch (err) {
      db.close();
      if (!/locked|busy/i.test(String((err as Error)?.message))) throw err;
    }
    await new Promise((r) => setTimeout(r, 40 + Math.random() * 120));
  }
  return null;
}

export function openRun(dir: string) {
  const file = path.join(dir, "host.json");
  let last: RunFile | null = null;
  if (existsSync(file)) {
    // Only its ID is worth keeping, and a new one would make every request of a device ask again.
    try { last = JSON.parse(readFileSync(file, "utf8")) as RunFile; } catch { renameSync(file, `${file}.broken`); }
  }
  const boot = bootId();
  const before: Before | undefined = last ? (last.stoppedAt ? { ended: "stopped", at: last.stoppedAt } : { ended: sameBoot(last.boot, boot) ? "crashed" : "rebooted", at: last.seenAt }) : undefined;
  const now: RunFile = { host: last?.host || randomUUID(), run: randomUUID(), boot, pid: process.pid, startedAt: Date.now(), seenAt: Date.now() };
  const save = (): void => {
    writeFileSync(`${file}.tmp`, JSON.stringify(now), { mode: 0o600, flush: true });
    renameSync(`${file}.tmp`, file);
  };
  save();
  const timer = setInterval(() => { now.seenAt = Date.now(); try { save(); } catch { /* the next time */ } }, 60_000);
  timer.unref();
  return { id: now.host, run: now.run, before, stop(): void { clearInterval(timer); now.stoppedAt = Date.now(); try { save(); } catch { /* it will look like a crash */ } } };
}
export type Run = ReturnType<typeof openRun>;
