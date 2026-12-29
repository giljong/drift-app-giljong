import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { world } from "./helpers/engine-world";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const settings = { policy: { qa: "always" } };
async function start() {
  const h = world({ settings });
  const id = await h.start("결제 로직 수정");
  await h.work(id);
  h.w.tree.files["src/pay.ts"] = "2";
  await h.report(id);
  await h.endTurn(id);
  expect(h.t(id).status).toBe("checking");
  return { h, id };
}

it("검수 중 질문과 대기열 변경은 검수를 중단하지 않고 통과 뒤 한 번만 실행한다", async () => {
  const {h,id} = await start();
  const t = h.t(id);
  const q = id + ".Q1";
  await h.work(q);
  h.e.instruct(id, "지금 진행 상황 알려줘?");
  expect(t.followUps).toBeUndefined();
  expect(t.addenda).toHaveLength(0);
  h.e.instruct(id, "후속 작업", false, [], "first");
  h.e.instruct(id, "후속 작업", false, [], "first");
  h.e.instruct(id, "삭제 예정", false, [], "second");
  const [a,b] = t.followUps!;
  expect(t.followUps).toHaveLength(2);
  const edit = {mode:"edit", id:a!.id, revision:1} as const;
  expect(h.e.instruct(id,"수정한 후속 작업",false,[],"edit",edit)).toEqual({ok:true});
  expect(h.e.instruct(id,"과거 수정",false,[],"stale",edit)).toHaveProperty("error");
  expect(h.e.instruct(id,"",false,[],"cancel",{mode:"cancel", id:b!.id, revision:1})).toEqual({ok:true});
  expect(t.status).toBe("checking");
  expect(t.report).toBeDefined();
  expect(h.w.closed).not.toContain(h.w.cards[q]);
  await h.pass(q);
  expect(t.qa.at(-1)?.verdict).toBe("pass");
  expect(t.status).toBe("running");
  expect(t.report).toBeUndefined();
  expect(t.activeFollowUp?.text).toBe("수정한 후속 작업");
  expect(t.events.some(e => e.type === "status:done")).toBe(false);
  expect(h.w.sent.filter(x => x.text.includes("수정한 후속 작업"))).toHaveLength(1);
  const restored = world({state:h.w.saved, settings});
  expect(restored.t(id).uncertainInstructions).toHaveLength(1);
  expect(restored.e.resume(id)).toHaveProperty("error");
  expect(restored.w.sent).toHaveLength(0);
  h.e.dispose(); restored.e.dispose();
});

it("단계 보고에서 지정한 검수 이후 필수 작업을 완료 알림 전에 실행한다", async () => {
  const h = world({settings:{policy:{qa:"off"}}});
  const id = await h.start();
  await h.work(id);
  await h.report(id,{after_review:"승인된 후속 작업 진행"});
  await h.endTurn(id);
  expect(h.t(id).status).toBe("running");
  expect(h.w.sent.at(-1)?.text).toContain("승인된 후속 작업 진행");
  expect(h.w.notices).not.toContain(id+":done");
  await h.work(id);
  await h.report(id);
  expect(h.t(id).status).toBe("done");
  expect(h.t(id).activeFollowUp).toBeUndefined();
  h.e.dispose();
});

it("검사 실패 시 남은 작업은 대기하며 재시작 후에도 대기 번호를 보존한다", async () => {
  const h = world({settings:{policy:{qa:"off"}},verify:{status:"failed",summary:"실패"}});
  const id = await h.start();
  await h.work(id);
  h.w.tree.files["a.ts"]="1";
  h.e.instruct(id,"다음",false,[],"one",{mode:"after"});
  await h.report(id);
  expect(h.t(id).status).toBe("waiting");
  expect(h.e.accept(id)).toHaveProperty("error");
  const b = world({state:h.w.saved});
  b.e.instruct(id,"다음",false,[],"one",{mode:"after"});
  expect(b.t(id).followUps).toHaveLength(1);
  expect(b.w.sent).toHaveLength(0);
  h.e.dispose(); b.e.dispose();
});

it("저장 실패는 전송 성공으로 처리하지 않으며 같은 번호로 재시도할 수 있다", async () => {
  let writable = false;
  const h = world({deps:{checkpoint:()=>writable}});
  const id = await h.start();
  const send = () => h.e.instruct(id,"다음",false,[],"one",{mode:"after"});
  expect(send()).toEqual({error:"save_failed"});
  writable = true;
  expect(send()).toEqual({ok:true});
  expect(h.t(id).followUps).toHaveLength(1);
  h.e.dispose();
});

it("검수 뒤에 실행된 사용자의 말은 미룬 독립 업무를 다시 묻게 한다", async () => {
  const h = world({ settings });
  const id = await h.start("결제 로직 수정");
  await h.work(id);
  const ask = () => h.call(id, "task_propose", { title: "점검", goal: "읽기만 한다", start: true });
  const card = () => h.e.decisions().find((d) => d.kind === "start");
  await ask();
  h.e.decide(card()!.id, { option: "start-later" });
  h.w.tree.files["src/pay.ts"] = "2";
  await h.report(id);
  await h.endTurn(id);
  await ask();
  expect(card()).toBeUndefined();
  await h.settle(10);
  h.e.instruct(id, "이제 독립 업무로 시작해 줘", false, [], "go");
  const q = id + ".Q1";
  await h.work(q);
  await h.pass(q);
  expect(h.t(id).activeFollowUp).toBeDefined();
  await ask();
  expect(card()).toBeDefined();
  h.e.dispose();
});
