import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";

/** The real task service on a real disk, with an AI program that only writes down what it is given. */
vi.mock("electron", () => ({ app: { getPath: () => os.tmpdir() }, safeStorage: {}, shell: {}, dialog: {}, nativeImage: {} }));
const { createTaskService } = await import("../../electron/tasks/service");

export type Answer = { ok?: true; id?: string; error?: string; already?: true; renew?: true };
export let root = "";
let running: Array<{ end: () => void }> = [];
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "drift-dispatch-")); mkdirSync(path.join(root, "project")); });
afterEach(() => { for (const x of running) x.end(); running = []; rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

/** `ran`: each prompt the AI program was made to run. */
export function app(data: string, ran: string[]) {
  const line = new Map<string, string>();
  let card = "";
  const on = new Map<string, (e: unknown, p: unknown) => unknown>();
  const s = createTaskService({
    dataDir: () => data, workFolder: () => root, agentInstalled: () => true, signedOut: async () => false, team: { noteTasks: () => undefined }, hosts: () => [], shellEnv: () => ({ PATH: "" }),
    locale: () => "ko", cardPid: () => 0, cardState: () => undefined, notify: () => undefined, closeCard: () => undefined, trash: async (f: string) => rmSync(f, { recursive: true, force: true }), secrets: { has: () => false },
    writeToCard: (id: string, typed: string) => {
      if (typed !== "\r") line.set(id, typed);
      else if (line.has(id)) { ran.push(line.get(id)!); line.delete(id); }
      return true;
    },
    send: (channel: string, p: { cardId: string; reqId: string }) => {
      if (channel === "tasks:open") {
        card = p.cardId;
        const launch = s.launchFor(card);
        if (launch && "prompt" in launch && launch.prompt) ran.push(launch.prompt);
        on.get("tasks:opened")!(null, { reqId: p.reqId });
      }
      return true;
    },
  } as never);
  const add = (c: string, f: (e: unknown, p: unknown) => unknown): void => void on.set(c, f);
  s.registerIpc({ handle: add, on: add } as never);
  running.push({ end: () => s.dispose() });
  const file = path.join(data, "tasks/state.json");
  return {
    s,
    call: async (c: string, p: unknown) => (await on.get(c)!(null, p)) as Answer,
    card: () => card,
    /** From here on the state cannot be written. */
    full: () => { if (existsSync(file)) renameSync(file, `${file}.kept`); mkdirSync(path.join(file, "x"), { recursive: true }); },
    /** There is room again. */
    room: () => { rmSync(file, { recursive: true }); renameSync(`${file}.kept`, file); },
    /** The app is gone at once, and starts again with what was on the disk then. */
    killed: (): string => {
      const next = mkdtempSync(path.join(root, "after-"));
      cpSync(data, next, { recursive: true });
      const at = path.join(next, "tasks/state.json");
      if (existsSync(`${at}.kept`)) { rmSync(at, { recursive: true }); renameSync(`${at}.kept`, at); }
      else if (existsSync(path.join(at, "x"))) rmSync(at, { recursive: true });
      return next;
    },
  };
}
/** Longer than it takes from the paste to Enter: what is sent by mistake must have had the time to run. */
export const ENTER_MS = 700;
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const times = (ran: string[], words: string): number => ran.filter((x) => x.includes(words)).length;
