import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => os.tmpdir() }, safeStorage: {}, shell: {}, dialog: {}, nativeImage: {} }));
const { createTaskService } = await import("../electron/tasks/service");

/** Two services that answer nothing useful, and write down the key they were given. */
let dir = "", servers: Server[] = [], keys: string[][] = [];
const at = (n: number): string => `http://127.0.0.1:${(servers[n]!.address() as AddressInfo).port}`;
const secrets = new Map<string, string>();
type Answer = { error?: string; settings?: { connections: Array<{ baseUrl: string }> }; services?: Record<string, { hasKey: boolean }> };
let call: (channel: string, p: unknown) => Promise<Answer>;
/** Names of secrets (or name=value) that cannot be written any more, and what writing them does then. */
let stuck: Record<string, "throws" | "refuses"> = {};

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "drift-connection-"));
  secrets.clear();
  stuck = {};
  keys = [[], []];
  servers = keys.map((k) => createServer((q, r) => { k.push(String(q.headers.authorization)); r.writeHead(500).end("{}"); }));
  await Promise.all(servers.map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r))));
  const s = createTaskService({
    dataDir: () => dir, workFolder: () => dir, agentInstalled: () => false, team: { noteTasks: () => undefined }, hosts: () => [], shellEnv: () => ({}), send: () => true,
    secrets: { ready: async () => undefined, available: async () => true, has: (n: string) => secrets.has(n), get: (n: string) => secrets.get(n) ?? "", set: async (n: string, v: string) => { const no = stuck[n] ?? stuck[`${n}=${v}`]; if (no === "throws") throw Object.assign(new Error("full"), { code: "ENOSPC" }); if (no) return false; if (v) secrets.set(n, v); else secrets.delete(n); return true; } },
  } as never);
  const on = new Map<string, (e: unknown, p: unknown) => unknown>();
  s.registerIpc({ handle: (c: string, f: (e: unknown, p: unknown) => unknown) => void on.set(c, f), on: () => undefined } as never);
  call = async (c, p) => (await on.get(c)!(null, p)) as Answer;
});
afterEach(() => {
  servers.forEach((s) => s.close());
  rmSync(dir, { recursive: true, force: true });
});
const one = (n: number) => ({ id: "demo", api: "openai", label: "Demo", model: "abc", auth: "bearer", baseUrl: at(n) });
/** The settings can be read, but not written any more. */
const full = (): void => { const f = path.join(dir, "tasks/settings.json"); rmSync(f, { force: true }); mkdirSync(path.join(f, "x"), { recursive: true }); };

it("keeps address and key together when the settings cannot be written", async () => {
  await call("tasks:connection-save", { connection: one(0), key: "first-key" });
  expect(keys[0]!.at(-1)).toBe("Bearer first-key");
  full();
  expect(await call("tasks:connection-save", { connection: one(1), key: "second-key" })).toEqual({ error: "not_saved" });
  expect(secrets.get("ai-demo")).toBe("first-key");
  // Without the key again it would go to an address it was not entered for.
  expect(await call("tasks:connection-save", { connection: one(1) })).toEqual({ error: "key_again" });
  expect([...new Set(keys[1])]).toEqual(["Bearer second-key"]);
});

it.each(["throws", "refuses"] as const)("never uses a key with an address it was not entered for, whatever cannot be written (%s)", async (how) => {
  // As an earlier version left it: a key, and no word on its address.
  await call("tasks:connection-save", { connection: one(0) });
  secrets.set("ai-demo", "first-key");
  stuck = { "ai-demo": how };
  expect(await call("tasks:connection-save", { connection: one(1), key: "second-key" })).toEqual({ error: "no_key_store" });
  // The pair of before still works, and only that one.
  let r = await call("tasks:connection-save", { connection: { ...one(0), label: "Other" } });
  expect(r.services!.demo!.hasKey).toBe(true);
  expect(await call("tasks:connection-save", { connection: one(1) })).toEqual({ error: "key_again" });
  expect(keys[1]!.filter((k) => k !== "Bearer second-key")).toEqual([]);
  // Both keys were tried, the settings are full, and the old key cannot be put back.
  stuck = { "ai-demo=first-key": how };
  const file = path.join(dir, "tasks/settings.json");
  const was = readFileSync(file, "utf8");
  full();
  expect(await call("tasks:connection-save", { connection: one(1), key: "second-key" })).toEqual({ error: "not_saved" });
  expect(secrets.get("ai-demo")).toBe("second-key");
  stuck = {};
  rmSync(file, { recursive: true });
  writeFileSync(file, was);
  r = await call("tasks:connection-save", { connection: { ...one(0), label: "Third" } });
  expect(r.services!.demo!.hasKey).toBe(false);
  expect(keys[0]).not.toContain("Bearer second-key");
});

it("leaves no key behind that could not be saved with its connection", async () => {
  await call("tasks:connection-save", { connection: one(0) });
  full();
  expect(await call("tasks:connection-save", { connection: one(0), key: "first-key" })).toEqual({ error: "not_saved" });
  expect([...secrets.keys()]).toEqual([]);
});

it("keeps the key of a connection whose removal cannot be written, and drops both otherwise", async () => {
  await call("tasks:connection-save", { connection: one(0), key: "first-key" });
  const written = readFileSync(path.join(dir, "tasks/settings.json"), "utf8");
  expect(written).not.toContain("first-key");
  await call("tasks:connection-remove", "demo");
  expect([...secrets.keys()]).toEqual([]);
  await call("tasks:connection-save", { connection: one(0), key: "first-key" });
  full();
  await expect(call("tasks:connection-remove", "demo")).rejects.toThrow();
  expect(secrets.get("ai-demo")).toBe("first-key");
  expect(existsSync(dir)).toBe(true);
});

it("says that a task has arrived only when it is on disk, and makes it once however often it is asked for", async () => {
  const file = path.join(dir, "tasks/state.json");
  const make = (requestId: string, goal: string) => call("tasks:create", { goal, requestId, hold: true }) as Promise<{ ok?: true; id?: string; error?: string }>;
  const kept = (): string[] => (JSON.parse(readFileSync(file, "utf8")) as { tasks: Array<{ goal: string }> }).tasks.map((x) => x.goal);
  const first = await make("r-1", "하나");
  expect(first).toMatchObject({ ok: true });
  expect(kept()).toEqual(["하나"]);
  // Nothing can be written there now.
  rmSync(file);
  mkdirSync(path.join(file, "x"), { recursive: true });
  expect(await make("r-2", "둘")).toEqual({ error: "save_failed" });
  rmSync(file, { recursive: true });
  const [again, twice] = await Promise.all([make("r-2", "둘"), make("r-2", "둘")]);
  expect(again).toMatchObject({ ok: true });
  expect(twice.id).toBe(again.id);
  expect(kept()).toEqual(["하나", "둘"]);
  expect(await make("r-1", "하나")).toMatchObject({ id: first.id });
});
