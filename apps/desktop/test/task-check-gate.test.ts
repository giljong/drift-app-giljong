import { vi, it, expect, beforeEach, afterEach } from "vitest";
import { world } from "./helpers/engine-world";
import type { LocalVerify } from "../src/shared/task-core";

vi.mock("node:os", async (load) => ({ ...await load<typeof import("node:os")>(), availableParallelism: () => 4, freemem: () => 2 ** 31 }));
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function submit(h: ReturnType<typeof world>) {
  const id = await h.start();
  await h.work(id);
  h.w.tree.files["src/pay.ts"] = "2";
  await h.report(id);
  return h.t(id);
}

it.each(["passed", "failed"] as const)("기능 검수가 먼저 끝나도 자동 검사 결과를 기다린다 %s", async (status) => {
  let release!: (v: LocalVerify) => void;
  const h = world({ settings: { policy: { qa: "always" } }, deps: {
    verify: async (_, o) => {
      o?.progress?.([{ command: "tsc", queuedAt: 1, status: "running" }]);
      return new Promise(resolve => { release = resolve; });
    },
  } });
  const t = await submit(h);
  expect(t.checkSteps?.[0]?.status).toBe("running");
  expect(t.qa.at(-1)?.checksPending).toBe(true);
  await h.work("T1.Q1");
  await h.pass("T1.Q1");
  expect(t.status).toBe("checking");
  release({ status, summary: status });
  await h.settle();
  expect(t.status).toBe(status === "passed" ? "done" : "waiting");
});

it("추가한 줄의 구문 오류는 독립 검수 없이 구현자에게 돌려보낸다", async () => {
  const h = world({ settings: { maxParallel: 1 }, verify: { status: "failed", summary: "tsc", detail: "src/pay.ts(1,8): error TS1109: Expression expected.", cause: "unknown" },
    deps: { changeDetails: async () => [{ path: "src/pay.ts", text: "let x = ;", added: ["let x = ;"], removed: [] }] } });
  const t = await submit(h);
  expect(t.qa.at(-1)?.verify?.cause).toBe("change");
  expect(t.status).toBe("running");
  expect(h.w.opened).toHaveLength(1);
});

it("일시적 실패는 한 번만 재시도하고 미확인으로 남긴다", async () => {
  let calls = 0;
  const h = world({ deps: { verify: async () => { calls++; return { status: "failed", cause: "transient", summary: "busy" }; } } });
  const t = await submit(h);
  expect(calls).toBe(2);
  expect(t.status).toBe("waiting");
  expect(t.qa.at(-1)?.verdict).toBe("unverified");
});

it.each([
  ["계정 별칭 수정", "전체 회귀 검사 통과 필수", false],
  ["계정 별칭 수정", "npm test 통과", false],
  ["최종 완료 전 전체 검사", "별칭 변경", false],
  ["계정 별칭 수정", "매번 전체 회귀 검사", true],
] as const)("완료 검사와 구현 중 검사의 범위를 구분한다 %s · %s", async (goal, criterion, always) => {
  const scopes: boolean[] = [];
  const h = world({ deps: { verify: async (_, options) => {
    scopes.push(!!options?.full);
    return { status: "passed", summary: options?.full ? "전체" : "부분" };
  } } });
  const id = await h.start(goal, { doneCriteria: [criterion] });
  await h.work(id);
  h.w.tree.files["apps/desktop/src/renderer/ai-accounts.ts"] = "2";
  await h.call(id, "project_checks", {});
  expect(scopes).toEqual([always]);
  await h.report(id);
  expect(scopes).toEqual([always, true]);
});
