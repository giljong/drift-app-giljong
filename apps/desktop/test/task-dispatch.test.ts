import path from "node:path";
import { expect, it, vi } from "vitest";
import { app, ENTER_MS, pause, root, times } from "./helpers/service-world";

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
