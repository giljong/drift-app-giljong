import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => os.tmpdir() }, safeStorage: {}, shell: {}, dialog: {}, nativeImage: {} }));
const { createTaskService } = await import("../electron/tasks/service");

type Answer = { ok?: true; id?: string; error?: string };
let root = "";
let running: Array<{ end: () => void }> = [];
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "drift-dispatch-")); mkdirSync(path.join(root, "project")); });
afterEach(() => { for (const x of running) x.end(); running = []; rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

/** The real service on a real disk, with a CLI that only writes down each prompt it was made to run. */
function app(data: string, ran: string[]) {
  const line = new Map<string, string>();
  let card = "";
  const on = new Map<string, (e: unknown, p: unknown) => unknown>();
  const s = createTaskService({
    dataDir: () => data, workFolder: () => root, agentInstalled: () => true, signedOut: async () => false, team: { noteTasks: () => undefined }, hosts: () => [], shellEnv: () => ({ PATH: "" }),
    locale: () => "ko", cardPid: () => 0, cardState: () => undefined, notify: () => undefined, closeCard: () => undefined, secrets: { has: () => false },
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
const ENTER_MS = 700;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const times = (ran: string[], words: string): number => ran.filter((x) => x.includes(words)).length;

it("저장하지 못한 지시는 CLI가 실행하지 않고, 앱이 죽었거나 디스크가 복구된 뒤에 같은 번호로 다시 보내면 한 번만 실행된다", async () => {
  const ran: string[] = [];
  const a = app(path.join(root, "data"), ran);
  const { id } = await a.call("tasks:create", { goal: "첫 업무", requestId: "make-1", cwd: path.join(root, "project") });
  await vi.waitFor(() => expect(times(ran, "첫 업무")).toBe(1), 5000);
  a.s.signal(a.card(), { type: "working" });
  a.s.signal(a.card(), { type: "idle" });
  // On disk before the disk fails.
  await a.call("tasks:instruct", { id, text: "진행 상황", requestId: "status-1", options: { mode: "status" } });
  a.full();
  const say = (x: ReturnType<typeof app>) => x.call("tasks:instruct", { id, text: "배포 문서를 고쳐", requestId: "say-1" });
  expect(await say(a)).toEqual({ error: "save_failed" });
  await pause(ENTER_MS);
  expect(times(ran, "배포 문서를 고쳐")).toBe(0);

  const after: string[] = [];
  const b = app(a.killed(), after);
  expect(await say(b)).toEqual({ ok: true });
  expect(await say(b)).toEqual({ ok: true });
  await pause(ENTER_MS);
  expect(times(after, "배포 문서를 고쳐")).toBe(1);

  // Or it goes on running: the words are kept, and go out when the user resumes.
  a.room();
  expect(await say(a)).toEqual({ ok: true });
  expect(times(ran, "배포 문서를 고쳐")).toBe(0);
  expect(await a.call("tasks:act", { id, action: "resume" })).toEqual({ ok: true });
  await vi.waitFor(() => expect(times(ran, "배포 문서를 고쳐")).toBe(1), 5000);
  expect(await say(a)).toEqual({ ok: true });
  await pause(ENTER_MS);
  expect(times(ran, "배포 문서를 고쳐")).toBe(1);
});

it("저장하지 못한 새 업무는 AI를 시작하지 않아, 앱이 죽은 뒤 같은 번호로 다시 만들어도 한 번만 시작된다", async () => {
  const ran: string[] = [];
  const a = app(path.join(root, "data"), ran);
  a.full();
  const make = (x: ReturnType<typeof app>) => x.call("tasks:create", { goal: "한 번만 할 일", requestId: "make-1", cwd: path.join(root, "project") });
  expect(await make(a)).toEqual({ error: "save_failed" });
  await pause(ENTER_MS);
  expect(times(ran, "한 번만 할 일")).toBe(0);

  const b = app(a.killed(), ran);
  const first = await make(b);
  expect(first).toMatchObject({ ok: true });
  expect(await make(b)).toMatchObject({ id: first.id });
  await vi.waitFor(() => expect(times(ran, "한 번만 할 일")).toBe(1), 5000);
  await pause(ENTER_MS);
  expect(times(ran, "한 번만 할 일")).toBe(1);
});
