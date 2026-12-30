import { mkdirSync, writeFileSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostCore, type HostCore } from "../electron/host/core";
import { hostPhone, type HostPhone } from "../electron/host/phone";
import { ownAddresses } from "../electron/mobile/service";
import type { MobileView } from "../src/shared/mobile";
import type { TasksState } from "../electron/tasks/service";
import type { SecretStore } from "../electron/secret-store";
import { hostWorld, type HostWorld } from "./helpers/host-world";

type Reply = Record<string, unknown>;
const agent = new https.Agent({ maxCachedSessions: 0 });
const wait = { timeout: 15_000, interval: 60 };

// The host runs on Linux; a Mac behaves the same here.
describe.skipIf(process.platform === "win32")("Desktop 없이 호스트에 붙은 휴대폰", () => {
  let w: HostWorld, core: HostCore, phone: HostPhone, addresses: string[];
  const keys = new Map<string, string>();
  const secrets: SecretStore = { ready: async () => undefined, available: async () => true, has: (n) => keys.has(n), get: (n) => keys.get(n) ?? "", set: async (n, v) => { keys.set(n, v); return true; } };
  const view = (): MobileView => phone.channels["host:mobile"]!(undefined, { id: "", name: "" }) as MobileView;
  const act = (what: string, more: object = {}): Promise<MobileView> => phone.channels["host:mobile-act"]!({ ...more, what }, { id: "", name: "" }) as Promise<MobileView>;
  async function start(store: SecretStore | undefined = secrets): Promise<void> {
    core = createHostCore({ dataDir: w.data, workFolder: w.root, locale: () => "ko", send: (channel) => phone?.news(channel) });
    phone = hostPhone({ dataDir: w.data, core, name: "사무실 리눅스", app: "1", locale: () => "ko", changed: () => undefined, addresses: () => addresses, ...(store ? { secrets: store } : {}) });
    await core.ready();
    await phone.start();
  }
  const stop = (): void => { phone.dispose(); core.dispose(); };
  const opens = (host: string, port: number): Promise<boolean> => new Promise((ok) => { const s = net.connect(port, host, () => { s.destroy(); ok(true); }); s.on("error", () => ok(false)); });
  /** `lost`: it is sent, and the connection goes before the answer is read. */
  const call = (at: string, token: string, body?: object, lost = false): Promise<Reply> => new Promise((ok, no) => {
    const req = https.request({ host: "127.0.0.1", port: view().port, path: at, method: body ? "POST" : "GET", rejectUnauthorized: false, agent, headers: token ? { authorization: `Bearer ${token}` } : {} }, (res) => {
      if (lost) { res.destroy(); return ok({}); }
      let s = "";
      res.on("data", (c) => (s += c));
      res.on("end", () => ok(JSON.parse(s) as Reply));
    });
    req.on("error", no);
    req.end(body && JSON.stringify(body));
  });
  async function pair(): Promise<string> {
    const code = new URL((await act("pair")).pairing!.link).searchParams.get("c");
    const answer = call("/pair", "", { v: 1, code, nonce: "n".repeat(22), name: "Phone" });
    await vi.waitFor(() => expect(view().ask).not.toBeNull(), wait);
    await act("answer", { id: view().ask!.id, level: "full" });
    return String((await answer).token);
  }
  const state = async (): Promise<TasksState> => (await core.call("tasks:state")) as TasksState;

  beforeEach(() => {
    w = hostWorld();
    for (const [k, v] of Object.entries(w.env)) vi.stubEnv(k, v);
    keys.clear();
    addresses = ["127.0.0.1"];
    mkdirSync(path.join(w.data, "mobile"), { recursive: true });
    writeFileSync(path.join(w.data, "mobile", "link.json"), JSON.stringify({ port: 20_000 + Math.floor(Math.random() * 20_000) }));
  });
  afterEach(() => { stop(); w.remove(); vi.unstubAllEnvs(); });

  it("F20: 사설 주소가 없으면 포트를 열지 않고 이유를 보이며, 고른 주소 하나에서만 듣는다", async () => {
    // What a server on the internet has: its public address is none of these.
    addresses = ownAddresses({ eth0: [{ address: "203.0.113.7", family: "IPv4", internal: false } as never] });
    expect(addresses).toEqual([]);
    await start();
    expect(await act("set", { on: true })).toMatchObject({ on: true, running: false, problem: "address", only: { chosen: "", from: [] } });
    // An address of the own network alone is not enough: the user says so first.
    const lan = ownAddresses()[0];
    addresses = ["127.0.0.1"];
    expect(await act("set", { on: true })).toMatchObject({ running: false, problem: "address" });
    expect(await opens("127.0.0.1", view().port)).toBe(false);
    expect(keys.size).toBe(0);
    expect(await act("set", { address: "127.0.0.1" })).toMatchObject({ running: true, problem: "", addresses: ["127.0.0.1"] });
    expect(await opens("127.0.0.1", view().port)).toBe(true);
    if (lan) expect(await opens(lan, view().port)).toBe(false);
  }, 20_000);

  it("키를 둘 곳이 정해지기 전에는 켜지지 않고 파일에 아무 키도 남기지 않는다", async () => {
    await start(undefined);
    phone.dispose();
    phone = hostPhone({ dataDir: w.data, core, name: "x", app: "1", locale: () => "ko", changed: () => undefined, addresses: () => addresses });
    expect(await act("set", { on: true, address: "127.0.0.1" })).toMatchObject({ on: true, running: false, problem: "secrets" });
    expect(await opens("127.0.0.1", view().port)).toBe(false);
  }, 20_000);

  it("F19: 응답을 잃고 다시 보내도, 호스트를 다시 켠 뒤에도 지시는 한 번이며 승인·중단·재개가 된다", async () => {
    await start();
    await act("set", { on: true, address: "127.0.0.1" });
    await act("folder", { add: w.project });
    const token = await pair();
    const { ledger, now } = (await call("/here", token)) as { ledger: string; now: number };
    const stamp = () => ({ createdAt: Date.now(), sentAt: Date.now(), hostSeen: now, ledger });
    const made = { id: "phone-command-0001", cmd: "create", args: { goal: "ALLOW HOLD 휴대폰에서 만든 업무", folder: w.project }, stamp: stamp() };
    await call("/cmd", token, made, true);
    const r = await call("/cmd", token, made);
    expect(r).toMatchObject({ ok: true });
    const id = String(r.id);

    // Its AI asks for permission; nobody but the phone is there to answer.
    await vi.waitFor(async () => expect((await state()).decisions.some((d) => d.kind === "approval")).toBe(true), wait);
    const ask = (await state()).decisions.find((d) => d.kind === "approval")!;
    expect(await call("/cmd", token, { id: "phone-command-0002", cmd: "decide", args: { id: ask.id, option: "allow" } })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(w.calls("answer").map((c) => c.text).join()).toContain("allow"), wait);

    const say = { id: "phone-command-0003", cmd: "instruct", args: { id, text: "휴대폰의 추가 지시", requestId: "phone-request-00001" }, stamp: stamp() };
    await call("/cmd", token, say, true);
    expect(await call("/cmd", token, say)).toMatchObject({ ok: true });
    // An old screen does not stop what stands otherwise by now.
    expect(await call("/cmd", token, { id: "phone-command-0004", cmd: "pause", args: { id, seen: "done:1" } })).toMatchObject({ error: "changed" });
    const { stand } = (await call(`/task?id=${id}`, token)) as { stand: Record<string, string> };
    expect(await call("/cmd", token, { id: "phone-command-0005", cmd: "pause", args: { id, seen: stand.pause } })).toMatchObject({ ok: true });
    await vi.waitFor(async () => expect((await state()).tasks.find((x) => x.id === id)!.status).toBe("paused"), wait);

    stop();
    await start();
    // The same request in a new envelope, as an app sends it that was closed in between.
    expect(await call("/cmd", token, { ...say, id: "phone-command-0006" })).toMatchObject({ ok: true });
    w.go();
    expect(await call("/cmd", token, { id: "phone-command-0007", cmd: "act", args: { id, action: "resume" } })).toMatchObject({ ok: true });
    await vi.waitFor(async () => expect((await state()).tasks.find((x) => x.id === id)!.status).toBe("done"), { ...wait, timeout: 25_000 });
    expect((await state()).tasks.filter((x) => x.id === x.rootId)).toHaveLength(1);
    // Once to the one who does it; the reviewer reads it in the summary of the task.
    expect(w.calls("prompt").filter((c) => c.text.includes("휴대폰의 추가 지시") && !c.text.startsWith("[Drift QA"))).toHaveLength(1);
  }, 60_000);
});
