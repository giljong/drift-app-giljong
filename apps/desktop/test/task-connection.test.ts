import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
let gate: Promise<void> | undefined;

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "drift-connection-"));
  secrets.clear();
  gate = undefined;
  keys = [[], []];
  servers = keys.map((k) => createServer((q, r) => { k.push(String(q.headers.authorization)); r.writeHead(500).end("{}"); }));
  await Promise.all(servers.map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r))));
  const s = createTaskService({
    dataDir: () => dir, agentInstalled: () => false, team: { noteTasks: () => undefined }, hosts: () => [], shellEnv: () => ({}), send: () => true,
    secrets: { ready: async () => undefined, available: async () => true, has: (n: string) => secrets.has(n), get: (n: string) => secrets.get(n) ?? "", set: async (n: string, v: string) => { await gate; if (v) secrets.set(n, v); else secrets.delete(n); return true; } },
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

it("does not use a key that was entered for another address", async () => {
  await call("tasks:connection-save", { connection: one(0), key: "first-key" });
  // The app ended between the two: the new key is stored, the new address is not.
  secrets.set("ai-demo-for", at(1));
  secrets.set("ai-demo", "second-key");
  const r = await call("tasks:connection-save", { connection: { ...one(0), label: "Other" } });
  expect(r.services!.demo!.hasKey).toBe(false);
  expect(keys[0]).not.toContain("Bearer second-key");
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
