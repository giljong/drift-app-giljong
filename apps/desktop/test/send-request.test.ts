import { expect, it } from "vitest";
import { bindSend, SendRequests } from "../src/renderer/send-request";

it.each(["클릭 연타", "Enter 연타", "클릭 직후 Enter"])("%s 시 응답 전 중복 접수를 막고 다른 업무는 허용한다", async (kind) => {
  const sends = new SendRequests();
  const form = new EventTarget() as HTMLFormElement;
  const input = new EventTarget() as HTMLTextAreaElement;
  const click = () => { form.dispatchEvent(new Event("submit")); };
  form.requestSubmit = click;
  const enter = (props = {}) => input.dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter", ...props }));
  const sent: string[] = [];
  bindSend(form, input, () => {
    const id = sends.begin("가", "원문", ["첨부"]);
    if (id) sent.push(id);
    input.readOnly = sends.busy("가");
  });
  enter({ shiftKey: true });
  enter({ isComposing: true });
  enter({ repeat: true });
  expect(sent).toHaveLength(0);
  if (kind === "Enter 연타") enter();
  else click();
  expect(sends.busy("가")).toBe(true);
  if (kind === "클릭 연타") click();
  else enter();
  await Promise.resolve();
  click();
  expect(sent).toHaveLength(1);
  expect(sends.begin("나", "다른 업무", [])).toBeTruthy();
  sends.finish("가", true);
  expect(sends.busy("가")).toBe(false);
  input.readOnly = false;
  enter();
  expect(sent).toHaveLength(2);
  expect(sent[1]).not.toBe(sent[0]);
});

it("실패한 원문과 첨부에만 같은 요청 번호를 재사용한다", () => {
  const sends = new SendRequests();
  const first = sends.begin("가", "원문", ["첨부"]);
  sends.finish("가", false);
  expect(sends.begin("가", "원문", ["첨부"])).toBe(first);
  sends.finish("가", false);
  const edited = sends.begin("가", "수정", ["첨부"]);
  expect(edited).not.toBe(first);
  sends.finish("가", false);
  expect(sends.begin("가", "수정", [])).not.toBe(edited);
});
