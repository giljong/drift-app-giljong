import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHostLink, type HostLink } from "../electron/hosts/link";
import type { TasksState } from "../electron/tasks/service";
import type { HostSummary, Version } from "../src/shared/host-protocol";
import { hostWorld, type HostWorld } from "./helpers/host-world";

const program = path.resolve(__dirname, "../out/host-test/drift-host.cjs");
const wait = { timeout: 12_000, interval: 60 };

/** The real program in processes of its own, reached the way ssh reaches it: over the standard input and output of `connect`. */
describe.skipIf(process.platform === "win32")("원격 호스트 프로그램", () => {
  beforeAll(async () => {
    const { buildHost } = (await import(/* @vite-ignore */ path.resolve(__dirname, "../../../scripts/build-host.mjs"))) as { buildHost: (out: string) => Promise<string> };
    await buildHost(program);
  });
  let w: HostWorld;
  let links: HostLink[] = [];
  let children: ChildProcess[] = [];
  beforeEach(() => { w = hostWorld(); links = []; children = []; });
  afterEach(async () => {
    for (const l of links) l.close();
    await run("stop", "--force");
    for (const c of children) if (c.exitCode === null) c.kill("SIGKILL");
    w.remove();
  });

  const start = (...args: string[]): ChildProcess => {
    const c = spawn(process.execPath, [program, ...args, "--data", w.data], { env: w.env, cwd: w.home, stdio: ["pipe", "pipe", "pipe"] });
    children.push(c);
    return c;
  };
  const run = (...args: string[]): Promise<{ code: number | null; out: string; err: string }> =>
    new Promise((resolve) => {
      const c = start(...args);
      let out = "", err = "";
      c.stdout!.on("data", (d) => { out += d; });
      c.stderr!.on("data", (d) => { err += d; });
      c.on("close", (code) => resolve({ code, out: out.trim(), err: err.trim() }));
    });
  function desktop(name = "노트북", protocol?: Version) {
    const events: Array<{ channel: string; payload: unknown }> = [];
    let child: ChildProcess;
    const link = createHostLink({
      open: () => (child = start("connect")) as never, me: { id: name, name }, app: "test", waits: [50], ...(protocol ? { protocol } : {}),
      onState: () => undefined, onEvent: (channel, payload) => events.push({ channel, payload }),
    });
    links.push(link);
    link.connect();
    const call = <T>(channel: string, arg?: unknown): Promise<T> => link.call(channel, arg) as Promise<T>;
    return {
      link, events, call,
      on: () => expect.poll(() => link.state().is, wait).toBe("on"),
      /** Cut off without a word, as when the cable is pulled or Drift is killed. */
      cut: () => child.kill("SIGKILL"),
      task: async (id: string) => (await call<TasksState>("tasks:state")).tasks.find((t) => t.id === id)!,
      create: (goal: string, requestId: string, stamp: object = { createdAt: Date.now(), sentAt: Date.now(), hostSeen: link.state().hello?.now, ledger: link.state().hello?.ledger }) =>
        call<{ ok?: true; id: string; error?: string; already?: true }>("tasks:create", { goal, cwd: w.project, requestId, stamp }),
    };
  }
  const hostPid = (): number => (JSON.parse(readFileSync(path.join(w.data, "host.json"), "utf8")) as { pid: number }).pid;
  const summary = async (): Promise<HostSummary> => JSON.parse((await run("status")).out) as HostSummary;

  it("F8: Desktop이 업무 중에 끊겨도 검수까지 끝나고, 다시 연결하면 호스트와 같은 상태를 본다", async () => {
    const d = desktop();
    await d.on();
    const { run: before, id: host } = d.link.state().hello!.host;
    const { id } = await d.create("HOLD 첫 업무", "r1");
    await expect.poll(() => w.given("HOLD 첫 업무"), wait).toBe(1);
    d.link.close();
    d.cut();
    w.go();
    await expect.poll(async () => (await summary()).tasks[0]?.status, wait).toBe("done");

    d.link.connect();
    await d.on();
    expect(d.link.state().hello!.host).toMatchObject({ id: host, run: before });
    expect((await d.task(id)).status).toBe("done");
    // Sent again because its answer never came: the task there is, not another one.
    expect(await d.create("HOLD 첫 업무", "r1")).toMatchObject({ id, already: true });
    expect((await d.call<TasksState>("tasks:state")).tasks.filter((t) => !t.parentId)).toHaveLength(1);
  }, 25_000);

  it("끊긴 연결은 스스로 돌아오고, 응답을 받지 못한 요청은 실패로 남아 다시 보내지지 않는다", async () => {
    const d = desktop();
    await d.on();
    const lost = d.create("HOLD 업무", "r1").then(() => "answered", (e: Error) => e.message);
    d.cut();
    expect(await lost).toBe("answer_lost");
    await d.on();
    // It is asked for, not sent again.
    const { of } = await d.call<{ of: Record<string, { state: string }> | unknown[] }>("tasks:requests", { ids: ["r1"] });
    expect(JSON.stringify(of)).toContain("r1");
    expect(w.given("HOLD 업무")).toBeLessThanOrEqual(1);
  }, 25_000);

  it("F10·F11: 호스트가 강제 종료되면 바로 다시 뜨고, 업무는 멈춘 채 사용자를 기다린다", async () => {
    const d = desktop();
    await d.on();
    const first = d.link.state().hello!;
    const { id } = await d.create("ALLOW HOLD 업무", "r1");
    await expect.poll(async () => (await d.task(id)).status, wait).toBe("waiting");
    const second = await run("serve");
    expect(second).toMatchObject({ code: 3 });
    expect(second.err).toContain("another host");

    process.kill(hostPid(), "SIGKILL");
    await expect.poll(() => d.link.state().hello!.host.run, wait).not.toBe(first.host.run);
    await d.on();
    expect(d.link.state().hello).toMatchObject({ host: { id: first.host.id }, ledger: first.ledger, before: { ended: "crashed" } });
    const t = await d.task(id);
    expect(t).toMatchObject({ status: "paused", statusReason: "restart" });
    // What was asked by the run before is over: an answer to it allows nothing.
    expect(await d.call("tasks:decide", { id, option: "allow" })).toMatchObject({ error: expect.any(String) });
    w.go();
    await new Promise((r) => setTimeout(r, 1200));
    expect(w.given("ALLOW HOLD 업무")).toBe(1);
    expect((await d.task(id)).status).toBe("paused");
  }, 25_000);

  it("F12: 입력은 한 기기에서만 들어가고, 넘겨받은 뒤 늦게 온 입력은 버려진다", async () => {
    const [a, b] = [desktop("노트북"), desktop("데스크톱")];
    await a.on();
    await b.on();
    const { id } = await a.create("HOLD 업무", "r1");
    await expect.poll(() => w.given("HOLD 업무"), wait).toBe(1);
    const [{ cardId }] = await a.call<Array<{ cardId: string; taskId: string }>>("tasks:sessions");
    for (const d of [a, b]) expect(await d.call("host:term-watch", { cardId })).toMatchObject({ holder: null, data: expect.stringContaining("working on") });
    const mine = await a.call<{ no: number }>("host:term-take", { cardId });
    expect(await b.call("host:term-take", { cardId })).toEqual({ error: "held", by: "노트북" });
    expect(await a.call("host:term-type", { cardId, no: mine.no, data: "쓰다 만 " })).toEqual({ ok: true });
    const taken = await b.call<{ no: number }>("host:term-take", { cardId, force: true });
    expect(taken).toMatchObject({ ok: true, unfinished: true });
    await expect.poll(() => a.events.filter((e) => e.channel === "host:lease").at(-1)?.payload, wait).toMatchObject({ holder: { name: "데스크톱" } });
    expect(await a.call("host:term-type", { cardId, no: mine.no, data: "늦은 입력" })).toEqual({ error: "lease_over" });
    await b.call("host:term-type", { cardId, no: taken.no, data: "이어서 씀\r" });
    w.go();
    await expect.poll(() => w.calls("prompt").map((c) => c.text), wait).toContain("쓰다 만 이어서 씀");
    expect(JSON.stringify(w.calls("prompt"))).not.toContain("늦은 입력");
    expect(id).toBe("T1");
  }, 25_000);

  it("F13: 주 번호가 다르면 요약과 중단만 되고, 새 형식의 업무 파일은 열지도 고치지도 않는다", async () => {
    const d = desktop();
    await d.on();
    await d.create("HOLD 업무", "r1");
    await expect.poll(() => w.given("HOLD 업무"), wait).toBe(1);
    const old = desktop("옛 버전", { major: 9, minor: 0 });
    await old.on();
    expect(old.link.state()).toMatchObject({ level: "basic", update: "host" });
    expect(await old.call("host:summary")).toMatchObject({ tasks: [{ id: "T1" }], busy: 1 });
    await expect(old.create("또 하나", "r2")).rejects.toThrow("version_differs");
    await expect(old.call("tasks:decide", { id: "T1", option: "allow" })).rejects.toThrow("version_differs");
    expect(await old.call("host:stop-task", { id: "T1" })).toEqual({ ok: true });
    expect((await d.task("T1")).status).toBe("paused");

    for (const l of links) l.close();
    expect((await run("stop")).out).toBe("stopped");
    const file = path.join(w.data, "tasks/state.json");
    const newer = JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), format: 99, more: "나중 버전의 것" });
    writeFileSync(file, newer);
    const again = desktop();
    await again.on();
    expect((await again.call<TasksState>("tasks:state")).requests.problem).toBe("state_newer");
    expect(await again.create("새 업무", "r3")).toMatchObject({ error: "state_newer" });
    again.link.close();
    await run("stop");
    expect(readFileSync(file, "utf8")).toBe(newer);
  }, 25_000);

  it("포트를 열지 않고, 파일은 본인만 읽으며, 목록에 없는 요청과 번호 없는 지시를 받지 않는다", async () => {
    const d = desktop();
    await d.on();
    expect(statSync(w.data).mode & 0o077).toBe(0);
    expect(statSync(path.join(w.data, "host.sock")).mode & 0o077).toBe(0);
    for (const c of ["tasks:connection-save", "tasks:reveal", "tasks:pick-files", "tasks:provider-models", "verify:run", "constructor"]) await expect(d.call(c, {})).rejects.toThrow("not_allowed");
    await expect(d.call("tasks:create", { goal: "번호 없음", cwd: w.project })).rejects.toThrow("no_request_id");
    // Written for a list of requests this host does not know: it cannot tell whether it has run.
    expect(await d.create("시각 없음", "r9", {})).toMatchObject({ error: "request_confirm" });
    expect(existsSync(path.join(w.home, "calls.log"))).toBe(false);
  }, 25_000);
});
