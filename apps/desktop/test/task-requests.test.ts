import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { pressedFor } from "../src/shared/task-standing";
import type { TasksState } from "../electron/tasks/service";
import { app, ENTER_MS, pause, root, times, type Answer } from "./helpers/service-world";

const project = () => path.join(root, "project");
type App = ReturnType<typeof app>;
const stateOf = async (a: App) => (await a.call("tasks:state", null)) as unknown as TasksState;
/** What a device sends along when the user has just pressed the button. */
async function stamp(a: App, more = {}) {
  const { requests } = await stateOf(a);
  return { createdAt: 1000, sentAt: 1000, hostSeen: requests.now, ledger: requests.ledger, ...more };
}
/** A task whose AI has had its first words and rests. */
async function resting(a: App, ran: string[], goal = "첫 업무"): Promise<string> {
  const { id } = await a.call("tasks:create", { goal, requestId: `make-${goal.length}`, cwd: project(), stamp: await stamp(a) });
  await vi.waitFor(() => expect(times(ran, goal)).toBe(1), 5000);
  a.s.signal(a.card(), { type: "working" });
  a.s.signal(a.card(), { type: "idle" });
  return id!;
}

it("F4a: 전달 표시를 저장한 뒤 CLI에 넘기기 전이나 후에 죽으면 알 수 없음으로 남고, 사용자가 고를 때만 다시 전달된다", async () => {
  for (const [at, wait] of [["before", 0], ["after", ENTER_MS]] as const) {
    const ran: string[] = [];
    const a = app(path.join(root, at), ran);
    const id = await resting(a, ran);
    const say = async (x: App) => x.call("tasks:instruct", { id, text: "배포 문서를 고쳐", requestId: "say-1", stamp: await stamp(x) });
    expect(await say(a)).toEqual({ ok: true });
    await pause(wait);
    expect(times(ran, "배포 문서를 고쳐")).toBe(wait ? 1 : 0);

    const after: string[] = [];
    const b = app(a.killed(), after);
    a.s.dispose();
    expect(await say(b)).toEqual({ ok: true });
    await pause(ENTER_MS);
    expect(times(after, "배포 문서를 고쳐")).toBe(0);
    const t = (await stateOf(b)).tasks.find((x) => x.id === id)!;
    expect([t.status, t.uncertainInstructions?.length]).toEqual(["paused", 1]);
    expect(await b.call("tasks:act", { id, action: "resend-instructions" })).toEqual({ ok: true });
    await b.call("tasks:act", { id, action: "resume" });
    await vi.waitFor(() => expect(times(after, "배포 문서를 고쳐")).toBe(1), 5000);
  }
}, 20_000);

it("F5: 접수 응답을 잃고 다시 보내거나 두 연결에서 동시에 보내도 업무와 지시는 한 번만 실행된다", async () => {
  const ran: string[] = [];
  const a = app(path.join(root, "data"), ran);
  const make = { goal: "한 번만 할 일", requestId: "make-1", cwd: project(), stamp: await stamp(a) };
  const [x, y] = await Promise.all([a.call("tasks:create", make), a.call("tasks:create", make)]);
  expect(y!.id).toBe(x!.id);
  expect(await a.call("tasks:create", make)).toEqual({ ok: true, id: x!.id, already: true });
  await vi.waitFor(() => expect(times(ran, "한 번만 할 일")).toBe(1), 5000);
  a.s.signal(a.card(), { type: "working" });
  a.s.signal(a.card(), { type: "idle" });
  const say = { id: x!.id, text: "이어서 할 일", requestId: "say-1", stamp: await stamp(a) };
  expect(await Promise.all([a.call("tasks:instruct", say), a.call("tasks:instruct", say)])).toEqual([{ ok: true }, { ok: true }]);
  expect(await a.call("tasks:instruct", { ...say, text: "다른 내용" })).toEqual({ error: "request_conflict" });
  await pause(ENTER_MS);
  expect([times(ran, "한 번만 할 일"), times(ran, "이어서 할 일"), times(ran, "다른 내용")]).toEqual([1, 1, 0]);
  expect((await stateOf(a)).tasks).toHaveLength(1);
  // Asking what became of them runs nothing.
  expect(await a.call("tasks:requests", { ids: ["say-1", "never"], ledger: "other" })).toMatchObject({ of: [{ id: "say-1", state: "done", result: { ok: true } }, { id: "never", state: "confirm" }] });
});

it("F6a·F6c: 지시 201건 뒤나 업무를 삭제한 뒤에 다시 보내도 처음 요청은 다시 실행되지 않는다", async () => {
  const ran: string[] = [];
  const a = app(path.join(root, "data"), ran);
  const id = await resting(a, ran);
  const say = async (x: App, n: number) => x.call("tasks:instruct", { id, text: `지시 ${n}번`, requestId: `say-${n}`, stamp: await stamp(x) });
  await say(a, 1);
  await vi.waitFor(() => expect(times(ran, "지시 1번")).toBe(1), 5000);
  a.s.signal(a.card(), { type: "working" });
  for (let n = 1001; n <= 1201; n++) await say(a, n);
  const after: string[] = [];
  const b = app(a.killed(), after);
  expect(await say(b, 1)).toEqual({ ok: true });
  expect((await stateOf(b)).tasks.find((x) => x.id === id)!.outbox.filter((m) => m.text === "지시 1번")).toHaveLength(1);
  await b.call("tasks:act", { id, action: "cancel" });
  expect(await b.call("tasks:remove", id)).toMatchObject({ ok: true });
  expect(await b.call("tasks:create", { goal: "첫 업무", requestId: "make-4", cwd: project(), stamp: await stamp(b) })).toEqual({ ok: true, id, already: true });
  expect((await stateOf(b)).tasks).toHaveLength(0);
}, 20_000);

it("오래되었거나 다른 장부에 보낸 요청은 실행하지 않고 확인을 청하며, 확인받으면 같은 번호로 받는다", async () => {
  const ran: string[] = [];
  const a = app(path.join(root, "data"), ran);
  const make = async (more: object): Promise<Answer> => a.call("tasks:create", { goal: "늦게 온 일", requestId: "make-1", cwd: project(), stamp: await stamp(a, more) });
  expect(await make({ sentAt: 1000 + 601_000 })).toEqual({ error: "request_confirm" });
  expect(await make({ ledger: "other", confirmed: true })).toEqual({ error: "request_confirm", renew: true });
  expect((await stateOf(a)).tasks).toHaveLength(0);
  expect(await make({ sentAt: 1000 + 601_000, confirmed: true })).toMatchObject({ ok: true });
});

it("재시도는 번호마다 한 번만 하고, 멈춤과 받아들임은 보던 상태가 달라졌으면 하지 않는다", async () => {
  const ran: string[] = [];
  const a = app(path.join(root, "data"), ran);
  const id = await resting(a, ran);
  const seen = async (action: string) => { const t = (await stateOf(a)).tasks.find((x) => x.id === id)!; return pressedFor(action, t as never, t as never)!; };
  const act = (action: string, more: object = {}) => a.call("tasks:act", { id, action, ...more });
  const old = await seen("cancel");
  await a.call("tasks:instruct", { id, text: "하나 더", requestId: "say-1" });
  expect(await act("cancel", { seen: old })).toEqual({ error: "changed" });
  expect(await act("cancel", { seen: await seen("cancel") })).toEqual({ ok: true });
  const again = { requestId: "retry-1", stamp: await stamp(a) };
  expect(await act("retry", again)).toEqual({ ok: true });
  await act("cancel");
  // The first one was done; a late second try does not start the task the user has stopped since.
  expect(await act("retry", again)).toEqual({ ok: true });
  expect((await stateOf(a)).tasks[0]!.status).toBe("cancelled");
});

it("F9: 두 기기가 동시에 허용과 거부를 눌러도 하나만 적용되고, 답이 없으면 스스로 허용하지 않는다", async () => {
  const ran: string[] = [];
  const a = app(path.join(root, "data"), ran);
  await resting(a, ran);
  a.s.signal(a.card(), { type: "working" });
  let answer: unknown;
  void a.s.askPermission(a.card(), { tool_name: "Bash", tool_input: { command: "npm publish" } }).then((r) => { answer = r; });
  await vi.waitFor(async () => expect((await stateOf(a)).decisions).toHaveLength(1));
  const decision = (await stateOf(a)).decisions[0]!.id;
  await pause(100);
  expect(answer).toBeUndefined();
  const both = await Promise.all([a.call("tasks:decide", { id: decision, option: "deny" }), a.call("tasks:decide", { id: decision, option: "allow" })]);
  expect(both).toEqual([{ ok: true }, { error: "gone" }]);
  await vi.waitFor(() => expect(JSON.stringify(answer)).toContain('"deny"'));
});

it("이전 형식의 사본을 남기지 못해도 업무를 그대로 열고 손상된 파일로 다루지 않는다", async () => {
  const dir = path.join(root, "full");
  const a = app(dir, []);
  await a.call("tasks:create", { goal: "있던 업무", requestId: "make-1", cwd: project() });
  a.s.dispose();
  const file = path.join(dir, "tasks/state.json");
  const { format: _, ...old } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify(old));
  // Nothing can be written to that name, and what was begun cannot be taken away either.
  mkdirSync(path.join(dir, "tasks/state.json.format-0.part/x"), { recursive: true });
  const b = app(dir, []);
  expect((await stateOf(b)).tasks.map((t) => t.goal)).toEqual(["있던 업무"]);
  expect(readdirSync(path.join(dir, "tasks")).filter((f) => /broken/.test(f))).toEqual([]);
});

it("이전 형식의 파일은 사본을 남기고 올리고, 나중 버전이 쓴 파일은 바꾸지 않고 아무것도 시작하지 않는다", async () => {
  const ran: string[] = [];
  const old = path.join(root, "old");
  mkdirSync(path.join(old, "tasks"), { recursive: true });
  const before = JSON.stringify({ seq: 1, tasks: [] });
  writeFileSync(path.join(old, "tasks/state.json"), before);
  const a = app(old, ran);
  await a.call("tasks:create", { goal: "첫 업무", requestId: "make-1", cwd: project() });
  expect(readFileSync(path.join(old, "tasks/state.json.format-0"), "utf8")).toBe(before);
  expect(JSON.parse(readFileSync(path.join(old, "tasks/state.json"), "utf8"))).toMatchObject({ format: 1, requests: { rows: [{ id: "make-1", kind: "create" }] } });

  const later = path.join(root, "later");
  mkdirSync(path.join(later, "tasks"), { recursive: true });
  const newer = JSON.stringify({ format: 99, seq: 7, tasks: "another shape" });
  writeFileSync(path.join(later, "tasks/state.json"), newer);
  const b = app(later, ran);
  expect((await stateOf(b)).requests.problem).toBe("state_newer");
  expect(await b.call("tasks:create", { goal: "못 만들 일", requestId: "make-2", cwd: project() })).toEqual({ error: "state_newer" });
  b.s.dispose();
  expect(readFileSync(path.join(later, "tasks/state.json"), "utf8")).toBe(newer);
  expect(readdirSync(path.join(later, "tasks")).filter((f) => f.startsWith("state.json"))).toEqual(["state.json"]);
});
