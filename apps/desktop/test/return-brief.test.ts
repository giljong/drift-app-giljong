import { expect, it } from "vitest";
import { readPositions, returnGroup } from "../src/shared/return-brief";
import { isolatedEnvironment, managedOpenCode } from "../electron/tasks/provider-runtime";

it("이전 기록, 같은 시각의 추가 이벤트, 재시작과 미해결 승인을 구분한다", () => {
  const event = { at: 1, type: "report", text: "" };
  const x = { id: "T1", uid: "one", rootId: "T1", projectDir: "/a", updatedAt: 1, events: [event], status: "done" as const };
  const p = readPositions([x]);
  expect(p.view(x).unseen).toBe(false);
  x.events.push(event);
  const row = { ...x, ...p.view(x) };
  expect(returnGroup([row, { ...row, id: "T2" }], false)).toBe("done");
  x.events.push(event);
  expect(p.acknowledge(x, row.cursor)).toBe(false);
  expect(p.acknowledge(x, p.view(x).cursor)).toBe(true);
  const restored = readPositions([x], p.snapshot());
  expect(restored.view(x).unseen).toBe(false);
  expect(restored.view({ ...x, projectDir: "/b" }).unseen).toBe(true);
  expect(returnGroup([{ ...x, ...restored.view(x) }], true)).toBe("answer");
});

it("OpenCode에 여러 형식의 모델 이름을 그대로 전달하고 한글 계정 폴더를 격리한다", () => {
  const make = (id: string, model = "deepseek-chat") => managedOpenCode({ id: "a", label: "개인", api: "chat", auth: "bearer", baseUrl: "https://example.org/v1", model },
    undefined, "한글 경로/" + id, "http://127.0.0.1:1234/ai/" + id);
  for (const model of ["deepseek-chat", "qwen/qwen3", "llama3:latest"]) expect(make("a", model).model).toBe("drift/" + model);
  const a = make("a");
  expect(a.env.XDG_DATA_HOME).not.toEqual(make("b").env.XDG_DATA_HOME);
  expect(JSON.parse(a.env.OPENCODE_CONFIG_CONTENT).provider.drift.options.baseURL).toBe("http://127.0.0.1:1234/ai/a");
  expect(isolatedEnvironment({ OpenAI_API_KEY: "x", OPENCODE_CONFIG: "y", PATH: "z" })).toEqual({ PATH: "z" });
});
