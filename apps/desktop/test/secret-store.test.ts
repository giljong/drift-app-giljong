import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ safeStorage: {} }));
const { createSecretStore } = await import("../electron/secret-store");

let dir = "";
let answer: Promise<boolean>;
let asked = 0;
const crypt = {
  isAsyncEncryptionAvailable: async () => answer,
  encryptStringAsync: async (s: string) => Buffer.from(`x${s}`),
  decryptStringAsync: async (b: Buffer) => {
    asked++;
    if (!(await answer) || b.toString()[0] !== "x") throw new Error("no");
    return { result: b.toString().slice(1), shouldReEncrypt: false };
  },
};
const store = (states: string[] = []) => createSecretStore(() => dir, (s) => states.push(s), crypt);

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "drift-secrets-"));
  answer = Promise.resolve(true);
  asked = 0;
});

describe("stored keys", () => {
  it("does not touch the system's key store when nothing is stored", async () => {
    const states: string[] = [];
    await store(states).ready();
    expect([asked, states]).toEqual([0, []]);
  });

  it("reads after a restart what was stored, and forgets what is removed", async () => {
    expect(await store().set("a", "one")).toBe(true);
    const next = store();
    expect(next.get("a")).toBe("");
    await next.ready();
    expect(next.get("a")).toBe("one");
    await next.set("a", "");
    expect([next.get("a"), next.has("a"), readdirSync(dir)]).toEqual(["", false, []]);
  });

  it("asks once and keeps everything when the user says no", async () => {
    for (const n of ["a", "b", "c"]) await store().set(n, n);
    answer = Promise.resolve(false);
    const states: string[] = [];
    const next = store(states);
    await next.ready();
    expect([asked, states, next.get("a"), next.has("a")]).toEqual([1, ["refused"], "", true]);
    expect(await next.set("d", "d")).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(["a.bin", "b.bin", "c.bin"]);
  });

  it("says that the system is waiting for the user, and still takes a new key", async () => {
    vi.useFakeTimers();
    await store().set("a", "one");
    let say: (ok: boolean) => void = () => undefined;
    answer = new Promise((r) => { say = r; });
    const states: string[] = [];
    const reading = store(states).ready();
    await vi.advanceTimersByTimeAsync(2000);
    expect(states).toEqual(["waiting"]);
    say(true);
    await reading;
    expect(states).toEqual(["waiting", ""]);
    vi.useRealTimers();
  });

  it("one damaged file does not take the others along", async () => {
    await store().set("b", "two");
    writeFileSync(path.join(dir, "a.bin"), "damaged");
    const states: string[] = [];
    const next = store(states);
    await next.ready();
    expect([next.get("a"), next.get("b"), states]).toEqual(["", "two", ["refused"]]);
  });
});
