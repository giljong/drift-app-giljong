import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { world } from "./helpers/engine-world";
import { handleRpc, toolsFor } from "../electron/tasks/tools";
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function team(extra = {}, finish = false) {
  const h = world({split:true, settings:{policy:{qa:"off"}}});
  const id = await h.start("통합", {policy:{git:"edit"}});
  await h.work(id);
  const child = id + ".1";
  const part = { goal:"작업", done_criteria:["검증"], scope:["src"], ...extra };
  const reply = await handleRpc({
    id: 1, method: "tools/call", params: { name: "task_delegate", arguments: { tasks: [part], finish } },
  }, {
    tools: toolsFor("lead", { delegation: true }),
    call: (name, args) => h.call(id, name, args),
  });
  expect(reply).toMatchObject({ result: { content: [{ type: "text" }] } });
  expect(reply).not.toHaveProperty("result.isError", true);
  const manage = (action:string, reason = "", target = child) => h.call(id,"task_children",{action,id:target,reason});
  return {h,id,child,manage};
}

it("총괄만 자신의 직접 하위 업무를 제어하고 타 업무와 검수는 보호한다",async()=>{
  for(const role of ["implement","qa-ui","review"] as const)
    expect(toolsFor(role,{delegation:true}).map(x=>x.name)).not.toContain("task_children");
  const {h,id,child,manage} = await team();
  const other = await h.start("별개");
  for(const target of [id,other,id+".Q1"]) expect(await manage("cancel","중복",target)).toHaveProperty("error");
  expect(await h.call(child,"task_children",{action:"list"})).toHaveProperty("error");
  expect(await manage("cancel")).toHaveProperty("error");
  h.e.pause(child);
  expect(await manage("resume")).toHaveProperty("error");
  expect(h.t(child).status).toBe("paused");
  h.e.dispose();
});

it("일시 중단과 재개 후 선택 업무 취소는 세션만 종료하고 상위 보고를 허용한다",async()=>{
  const {h,id,child,manage} = await team({workspace:"worktree"});
  await h.work(child);
  expect(await manage("pause")).toHaveProperty("text");
  expect(h.t(child).status).toBe("paused");
  expect(await manage("resume")).toHaveProperty("text");
  expect(h.t(child).policy.git).toBe("edit");
  const path = h.t(child).worktree?.path;
  expect(path).toBeTruthy();
  const token = h.tokens[child]!;
  await manage("cancel","총괄이 대신 처리");
  expect(h.t(child)).toMatchObject({status:"cancelled",cancellation:{by:id,reason:"총괄이 대신 처리"}});
  expect(h.e.taskByToken(token)).toBeUndefined();
  expect(h.closed).toContain(h.cards[child]);
  expect(await manage("list")).toMatchObject({text:expect.stringContaining("총괄이 대신 처리")});
  expect(await h.report(id)).toHaveProperty("text");
  await h.settle(2000);
  expect(h.t(id).status).toBe("done");
  h.e.dispose();
  const next=world({state:h.w.saved});
  expect(next.t(child)).toMatchObject({status:"cancelled",worktree:{path},policy:{git:"edit"},cancellation:{by:id}});
  next.e.dispose();
});

it.each([{required:true},{role:"review"}])("필수 업무와 리뷰를 취소해 완료 조건을 우회할 수 없다 %o",async extra=>{
  const {h,id,child,manage}=await team(extra,true);
  expect(await manage("cancel","생략")).toHaveProperty("error");
  h.e.cancel(child);
  await h.endTurn(id);
  await h.work(id);
  expect(await h.report(id)).toHaveProperty("error");
  expect(h.t(id).status).not.toBe("done");
  h.e.dispose();
});

it("보고한 하위 업무의 결과와 산출물은 조회만 가능하다",async()=>{
  const {h,child,manage}=await team();
  await h.work(child);
  await h.report(child,{summary:"검증 완료",artifacts:["result.md"]});
  expect(await manage("cancel","중복")).toHaveProperty("error");
  expect(await manage("list")).toMatchObject({text:expect.stringContaining("result.md")});
  h.e.dispose();
});
