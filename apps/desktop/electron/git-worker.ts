/**
 * Runs `git` from a worker thread. On Windows CreateProcess blocks the calling
 * thread (100-300 ms with a virus scanner), so listing a few dozen folders from
 * the main process froze every terminal for seconds.
 */
import { gitBin } from "./git-bin";
import { Worker } from "node:worker_threads";

const SOURCE = `
const { parentPort } = require("node:worker_threads");
const { execFile } = require("node:child_process");
parentPort.on("message", ({ id, file, args, input, maxBuffer }) => {
  const done = (out) => parentPort.postMessage({ id, out });
  try {
    const child = execFile(file, args, { windowsHide: true, maxBuffer }, (err, out) => done(err ? null : String(out ?? "")));
    if (child.stdin) {
      child.stdin.on("error", () => {});
      if (input !== undefined) child.stdin.end(input);
    }
  } catch { done(null); }
});`;

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, (out: string | null) => void>();

function failAll(): void {
  worker = null;
  const all = [...waiting.values()];
  waiting.clear();
  for (const done of all) done(null);
  // The next call starts a new worker.
}

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(SOURCE, { eval: true });
  w.on("message", (m: { id: number; out: string | null }) => {
    const done = waiting.get(m.id);
    waiting.delete(m.id);
    if (!waiting.size) w.unref();
    done?.(m.out);
  });
  w.on("error", () => worker === w && failAll());
  w.on("exit", () => worker === w && failAll());
  worker = w;
  return w;
}

/** stdout of `git -C <cwd> <args>`, or null when git fails or is missing. */
export function gitOut(cwd: string, args: string[], opts: { input?: string; maxBuffer?: number } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const id = ++seq;
    waiting.set(id, resolve);
    const w = getWorker();
    w.ref();
    w.postMessage({ id, file: gitBin(), args: ["-C", cwd, ...args], input: opts.input, maxBuffer: opts.maxBuffer ?? 4 * 1024 * 1024 });
  });
}

/** Windows: ends a process with all its descendants, also those without a console. */
export function killTree(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    const id = ++seq;
    waiting.set(id, resolve);
    const w = getWorker();
    w.ref();
    w.postMessage({ id, file: "taskkill", args: ["/PID", String(pid), "/T", "/F"], maxBuffer: 1024 * 1024 });
  });
}
