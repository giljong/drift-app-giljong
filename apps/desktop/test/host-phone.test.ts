import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostCore, type HostCore } from "../electron/host/core";
import { createKeyFiles } from "../electron/host/key-file";
import { hostPhone, type HostPhone } from "../electron/host/phone";
import { ownAddresses } from "../electron/mobile/service";
import type { MobileView } from "../src/shared/mobile";
import type { TasksState } from "../electron/tasks/service";
import { listFolder } from "../electron/hosts/pack";
import { hostWorld, type HostWorld } from "./helpers/host-world";

type Reply = Record<string, unknown>;
const agent = new https.Agent({ maxCachedSessions: 0 });
const wait = { timeout: 15_000, interval: 60 };

// The host runs on Linux; a Mac behaves the same here.
describe.skipIf(process.platform === "win32")("Desktop 없이 호스트에 붙은 휴대폰", () => {
  let w: HostWorld, core: HostCore, phone: HostPhone, addresses: string[];
  const view = (): MobileView => phone.channels["host:mobile"]!(undefined, { id: "", name: "" }) as MobileView;
  const act = (what: string, more: object = {}): Promise<MobileView> => phone.channels["host:mobile-act"]!({ ...more, what }, { id: "", name: "" }) as Promise<MobileView>;
  async function start(): Promise<void> {
    core = createHostCore({ dataDir: w.data, workFolder: w.root, locale: () => "ko", send: (channel) => phone?.news(channel) });
    phone = hostPhone({ dataDir: w.data, core, name: "사무실 리눅스", app: "1", locale: () => "ko", changed: () => undefined, addresses: () => addresses, keys: createKeyFiles(w.data, { temporary: [], upTo: path.dirname(w.root) }) });
    await core.ready();
    await phone.start();
  }
  const stop = (): void => { phone?.dispose(); core?.dispose(); };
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
    addresses = ["127.0.0.1"];
    mkdirSync(path.join(w.data, "mobile"), { recursive: true });
    writeFileSync(path.join(w.data, "mobile", "link.json"), JSON.stringify({ port: 20_000 + Math.floor(Math.random() * 20_000) }));
  });
  afterEach(() => { stop(); w.remove(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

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
    expect(existsSync(path.join(w.data, "keys"))).toBe(false);
    expect(await act("set", { address: "127.0.0.1" })).toMatchObject({ running: true, problem: "", addresses: ["127.0.0.1"] });
    expect(await opens("127.0.0.1", view().port)).toBe(true);
    if (lan) expect(await opens(lan, view().port)).toBe(false);
  }, 20_000);

  const keyFile = (): string => path.join(w.data, "keys", "mobile-key.key");
  const on = (): Promise<MobileView> => act("set", { on: true, address: "127.0.0.1" });
  const known = async (): Promise<{ pin: string; id: string }> => { const q = new URL((await act("pair")).pairing!.link).searchParams; await act("pair-end"); return { pin: q.get("p")!, id: q.get("i")! }; };
  /** Every file of the host that holds these words. */
  const holding = (words: string): string[] => readdirSync(w.root, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name)).filter((f) => readFileSync(f).includes(words));

  it("키는 이 계정만 읽는 파일 하나에만 있고, 다시 켜도 등록한 휴대폰이 그대로 붙는다", async () => {
    const said: unknown[] = [];
    for (const how of ["log", "warn", "error"] as const) vi.spyOn(console, how).mockImplementation((...a) => void said.push(...a));
    await start();
    expect(await on()).toMatchObject({ running: true, problem: "" });
    const mode = (f: string): number => statSync(f).mode & 0o777;
    expect([mode(path.dirname(keyFile())), mode(keyFile())]).toEqual([0o700, 0o600]);
    const body = readFileSync(keyFile(), "utf8").split("\n")[1]!;
    const [before, token] = [await known(), await pair()];
    stop();
    // A folder somebody opened is closed again; the key in it could not be read.
    chmodSync(path.dirname(keyFile()), 0o755);
    await start();
    expect(view()).toMatchObject({ running: true, devices: [{ name: "Phone" }] });
    expect(mode(path.dirname(keyFile()))).toBe(0o700);
    expect([await known(), await call("/here", token)]).toMatchObject([before, { ok: true }]);
    expect(holding(body)).toEqual([keyFile()]);
    expect(JSON.stringify([said, view(), await state()])).not.toContain(body);
    // What makes a folder a repository later does not take it along.
    expect(readFileSync(path.join(w.data, ".gitignore"), "utf8")).toBe("*\n");
  }, 20_000);

  it.each([
    ["다른 계정도 읽을 수 있는", (f: string) => chmodSync(f, 0o640)],
    ["링크로 바뀐", (f: string) => { renameSync(f, `${f}.moved`); symlinkSync(`${f}.moved`, f); }],
  ])("%s 키는 쓰지 않고, 새 키를 만들면 이전 휴대폰은 모두 끊긴다", async (_what, spoil) => {
    await start();
    await on();
    const [before, token] = [await known(), await pair()];
    stop();
    spoil(keyFile());
    await start();
    expect(view()).toMatchObject({ on: true, running: false, problem: "key_open", devices: [{ name: "Phone" }] });
    expect(await opens("127.0.0.1", view().port)).toBe(false);
    expect(await act("rekey")).toMatchObject({ running: true, problem: "", devices: [] });
    const after = await known();
    // The phone sees that it is the same computer, and that its key is another one.
    expect([after.id, after.pin === before.pin]).toEqual([before.id, false]);
    expect(await call("/here", token)).toEqual({ error: "unknown_device" });
    expect(await call("/here", await pair())).toMatchObject({ ok: true });
  }, 20_000);

  it("새 키를 둘 수 없으면 휴대폰을 지우지 않고, 교체하다 꺼져도 옛 키로 되돌아가지 않는다", async () => {
    await start();
    await on();
    await pair();
    const [folder, elsewhere] = [path.dirname(keyFile()), path.join(w.root, "elsewhere")];
    renameSync(folder, elsewhere);
    symlinkSync(elsewhere, folder);
    expect(await act("rekey")).toMatchObject({ running: false, problem: "key_folder", devices: [{ name: "Phone" }] });
    // What lies behind the link is not touched.
    expect(existsSync(path.join(elsewhere, "mobile-key.key"))).toBe(true);
    // Nor are the phones lost when the link leads nowhere for now, as with a disk that is not mounted.
    renameSync(elsewhere, `${elsewhere}-off`);
    expect(await act("rekey")).toMatchObject({ running: false, problem: "key_folder", devices: [{ name: "Phone" }] });
    rmSync(folder);
    renameSync(`${elsewhere}-off`, folder);
    expect(await on()).toMatchObject({ running: true, devices: [{ name: "Phone" }] });

    // The list of phones cannot be written: as far as it comes when the host is killed in the middle.
    const list = path.join(w.data, "mobile", "link.json");
    const before = readFileSync(list);
    rmSync(list);
    mkdirSync(path.join(list, "x"), { recursive: true });
    await expect(act("rekey")).rejects.toThrow();
    stop();
    rmSync(list, { recursive: true });
    writeFileSync(list, before);
    await start();
    expect(view()).toMatchObject({ running: false, problem: "key_lost", devices: [{ name: "Phone" }] });
  }, 20_000);

  it("키가 없어지면 몰래 새로 만들지 않고, 사용자가 고른 뒤에만 새 키로 켠다", async () => {
    await start();
    await on();
    await pair();
    stop();
    rmSync(keyFile());
    await start();
    expect(view()).toMatchObject({ running: false, problem: "key_lost", devices: [{ name: "Phone" }] });
    expect(existsSync(keyFile())).toBe(false);
    expect(await act("rekey")).toMatchObject({ running: true, devices: [] });
    // One that was not kept whole is as good as gone.
    await pair();
    stop();
    writeFileSync(keyFile(), "-----BEGIN PRIVATE KEY-----\n", { mode: 0o600 });
    await start();
    expect(view()).toMatchObject({ running: false, problem: "key_lost" });
  }, 20_000);

  it("저장소, 임시 폴더, 누구나 쓸 수 있는 폴더 안에는 키를 만들지 않는다", async () => {
    const tried = async (at: string, o?: Parameters<typeof createKeyFiles>[1]): Promise<unknown[]> => {
      mkdirSync(at, { recursive: true });
      const k = createKeyFiles(at, o);
      const done = await k.set("mobile-key", "x");
      await k.ready();
      return [done, k.trouble(), existsSync(path.join(at, "keys"))];
    };
    const here = { temporary: [], upTo: path.dirname(w.root) };
    expect(await tried(path.join(w.root, "a"), here)).toEqual([true, "", true]);
    expect(await tried(path.join(w.root, "b"))).toEqual([false, "key_place", false]);
    mkdirSync(path.join(w.root, "repo/.git"), { recursive: true });
    expect(await tried(path.join(w.root, "repo/deep/data"), here)).toEqual([false, "key_place", false]);
    mkdirSync(path.join(w.root, "all"));
    chmodSync(path.join(w.root, "all"), 0o777);
    expect(await tried(path.join(w.root, "all/data"), here)).toEqual([false, "key_place", false]);
  });

  it("끝까지 쓰지 못하면 이전 키도 새 조각도 남은 그대로다", async () => {
    const at = path.join(w.root, "a");
    const k = createKeyFiles(at, { temporary: [], upTo: path.dirname(w.root) });
    // Its name is taken by something that cannot be replaced.
    mkdirSync(path.join(at, "keys/mobile-key.key/x"), { recursive: true });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await k.set("mobile-key", "x")).toBe(false);
    expect(readdirSync(path.join(at, "keys"))).toEqual(["mobile-key.key"]);
  });

  it("키가 있는 폴더를 품은 폴더에서는 업무를 시작하지 않고, 폴더를 보낼 때도 넣지 않는다", async () => {
    await start();
    for (const cwd of [w.root, w.data, path.join(w.data, "keys")]) { mkdirSync(cwd, { recursive: true }); expect(await core.call("tasks:create", { goal: "정리", cwd, requestId: `r-${cwd.length}` })).toEqual({ error: "own_folder" }); }
    mkdirSync(path.join(w.home, ".drift-host/data/mobile"), { recursive: true });
    writeFileSync(path.join(w.home, ".drift-host/data/mobile/link.json"), "{}");
    expect(listFolder(w.home).files.filter((f) => f.path.includes(".drift-host"))).toEqual([]);
  });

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
