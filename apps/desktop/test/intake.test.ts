import { expect, it, vi } from "vitest";
import { prepareIntake } from "../electron/tasks/intake";

it("신규 접수에서 두 검사를 함께 시작하고 늦은 검사까지 기다린다", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    const start = vi.fn(async () => wait(120));
    const done = vi.fn();
    const p = prepareIntake(async () => { await wait(90); return "/main"; }, start).then(done);
    expect(start).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(119);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toHaveBeenCalledWith("/main");
  } finally { vi.useRealTimers(); }
});

it("로그인 조회 오류가 있으면 업무 준비를 완료하지 않는다", async () => {
  await expect(prepareIntake(async () => "/main", async () => { throw new Error("offline"); })).rejects.toThrow("offline");
});
