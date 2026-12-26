import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { approvalRisks } from "../src/shared/decisions";
import { createTaskService } from "../electron/tasks/service";
import { toolCall } from "../electron/tasks/tool-call";

const call = (tool_name: string, tool_input: object, cwd?: string) => toolCall({ tool_name, tool_input }, cwd);

describe("toolCall", () => {
  it("shows a command as it is", () => {
    expect(call("Bash", { command: "npm test\nls", description: "x" })).toEqual({ tool: "Bash", target: "npm test\nls", detail: "npm test\nls" });
  });

  it("업무 폴더 안의 실행 파일로 시작하는 Bash 명령도 그대로 표시한다", () => {
    const command = "/p/app/bin/run /p/app/a.js";
    expect(call("Bash", { command }, "/p/app")).toEqual({ tool: "Bash", target: command, detail: command });
  });

  it("표시 경로만 줄이고 변경 내용과 위험 판단용 전체 경로는 유지한다", () => {
    const file_path = "/p/billing/src/a.js";
    const c = call("Edit", { file_path, old_string: "a", new_string: file_path }, "/p/billing/");
    expect(c.detail).toBe(`${path.join("src", "a.js")}\n- a\n+ ${file_path}`);
    expect(c.target).toBe(file_path);
    expect(approvalRisks(c.tool, c.target)).toContain("money");
  });

  it("새 파일과 여러 곳을 수정하는 파일, 노트북도 상대 경로로 표시한다", () => {
    expect(call("Write", { file_path: "/p/app/new.js", content: "hi" }, "/p/app").detail).toBe("new.js\n+ hi");
    expect(call("MultiEdit", { file_path: "/p/app/a.js", edits: [{ old_string: "a", new_string: "b" }] }, "/p/app").detail).toBe("a.js\n- a\n+ b");
    expect(call("NotebookEdit", { notebook_path: "/p/app/n.ipynb", new_source: "1" }, "/p/app").detail).toBe("n.ipynb\n+ 1");
  });

  it.each(["/other/a.js", "/p/app2/a.js", "/p/app/../other/a.js", "/p/app/src/../../a.js"])("업무 폴더 밖의 경로를 그대로 표시한다 (%s)", (file_path) => {
    const c = call("Write", { file_path, content: "hi" }, "/p/app");
    expect(c.detail).toBe(`${file_path}\n+ hi`);
    expect(c.target).toBe(file_path);
  });

  it("이미 상대 경로인 입력과 경로처럼 보이는 검색어는 그대로 둔다", () => {
    expect(call("Edit", { file_path: "./src/a.js" }, "/p/app").detail).toBe("./src/a.js");
    expect(call("WebSearch", { query: "/p/app/src/a.js" }, "/p/app").detail).toBe("/p/app/src/a.js");
  });

  it("상대 경로와 전체 경로 모두에서 민감한 값을 가린다", () => {
    const c = call("Write", { file_path: "/p/app/token=example123", content: "hi" }, "/p/app");
    expect(c.detail).toBe("token=[hidden]\n+ hi");
    expect(c.target).toBe("/p/app/token=[hidden]");
  });

  it("shows what changes in a file, not only its name", () => {
    expect(call("Edit", { file_path: "/p/a.js", old_string: "a\nb\n", new_string: "a\nc\n" }).detail).toBe("/p/a.js\n- a\n- b\n+ a\n+ c");
    expect(call("Write", { file_path: "/p/n.js", content: "hi\n" }).detail).toBe("/p/n.js\n+ hi");
    expect(call("MultiEdit", { file_path: "/p/a.js", edits: [{ old_string: "a", new_string: "b" }, { old_string: "c", new_string: "" }] }).detail).toBe("/p/a.js\n- a\n+ b\n- c");
  });

  it("judges the risk by the file, not by the text written into it", () => {
    const c = call("Write", { file_path: "/p/notes.md", content: "never run rm -rf /\ngit push --force" });
    expect(approvalRisks(c.tool, c.target)).toEqual([]);
    expect(approvalRisks("Bash", call("Bash", { command: "rm -rf dist" }).target)).not.toEqual([]);
  });

  it("says when it is cut", () => {
    expect(call("Write", { file_path: "/p/a", content: "x".repeat(9000) }).detail).toMatch(/\n… \(\+\d+\)$/);
  });
});

describe("심볼릭 링크가 있는 업무 폴더", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "drift-approval-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, "app");
  const outside = path.join(dir, "app2");
  mkdirSync(cwd);
  mkdirSync(path.join(outside, "nested"), { recursive: true });
  writeFileSync(path.join(cwd, "a.js"), "내부");
  writeFileSync(path.join(outside, "a.js"), "외부");
  writeFileSync(path.join(outside, "nested", "a.js"), "외부");
  const link = path.join(cwd, "link");
  symlinkSync(path.join(outside, "nested"), link, "junction");
  const alias = path.join(dir, "alias");
  symlinkSync(cwd, alias, "junction");

  it.skipIf(process.platform === "win32")("링크를 따라간 뒤 상위 폴더로 이동하는 원래 경로를 유지한다", () => {
    const file_path = `${link}/../a.js`;
    expect(readFileSync(file_path, "utf8")).toBe("외부");
    const c = call("Edit", { file_path, old_string: "외부", new_string: "수정" }, cwd);
    expect(c.detail).toBe(`${file_path}\n- 외부\n+ 수정`);
    expect(c.target).toBe(file_path);
  });

  it("외부 링크 아래의 기존 파일과 새 파일은 전체 경로로 표시한다", () => {
    for (const file_path of [path.join(link, "a.js"), path.join(link, "new.txt"), path.join(link, "new", "a.txt")]) {
      expect(call("Write", { file_path, content: "안녕" }, cwd).detail).toBe(`${file_path}\n+ 안녕`);
    }
  });

  it("대상 파일이 없는 링크를 내부의 새 파일로 오인하지 않는다", () => {
    const broken = path.join(cwd, "broken");
    symlinkSync(path.join(outside, "missing"), broken, "junction");
    const file_path = path.join(broken, "a.js");
    expect(call("Write", { file_path, content: "값" }, cwd).detail).toBe(`${file_path}\n+ 값`);
  });

  it("업무 폴더 자체가 링크여도 내부 파일과 새 파일은 짧게 표시한다", () => {
    for (const name of ["a.js", path.join("new", "b.js")]) {
      expect(call("Write", { file_path: path.join(alias, name), content: "값" }, alias).detail).toBe(`${name}\n+ 값`);
    }
  });

  it("링크로 연 업무 폴더에서 실제 경로로 요청한 기존 파일을 짧게 표시한다", () => {
    const file_path = path.join(realpathSync.native(alias), "a.js");
    const c = call("Edit", { file_path, old_string: "내부", new_string: "수정" }, alias);
    expect(c.detail).toBe("a.js\n- 내부\n+ 수정");
    expect(c.target).toBe(file_path);
  });

  it("링크로 연 업무 폴더에서 실제 경로로 요청한 새 하위 폴더의 파일을 짧게 표시한다", () => {
    const name = path.join("src", "new", "b.js");
    const file_path = path.join(realpathSync.native(alias), name);
    const c = call("Write", { file_path, content: "값" }, alias);
    expect(c.detail).toBe(`${name}\n+ 값`);
    expect(c.target).toBe(file_path);
  });

  it("링크로 연 업무 폴더의 실제 경로 아래에서도 외부로 나가는 링크는 줄이지 않는다", () => {
    const file_path = path.join(realpathSync.native(alias), "link", "new.txt");
    expect(call("Write", { file_path, content: "값" }, alias).detail).toBe(`${file_path}\n+ 값`);
  });

  it.each([
    { name: "호출 성공", event: "PostToolUse", first: "첫째", second: "둘째", pathA: "a.js" },
    { name: "호출 실패", event: "PostToolUseFailure", first: "첫째", second: "둘째", pathA: "a.js" },
    { name: "한쪽에만 호출 ID가 있을 때", event: "PostToolUse", first: undefined, second: "둘째", pathA: "a.js" },
    { name: "호출 ID가 없을 때", event: "PostToolUse", first: undefined, second: undefined, pathA: `.${path.sep}a.js` },
  ])("같은 문구의 승인 중 완료된 요청만 닫는다 ($name)", async ({ event, first, second, pathA }) => {
    const data = mkdtempSync(path.join(dir, "state-"));
    const task = { id: "T1", rootId: "T1", role: "lead", status: "paused", cwd, sessions: [{ cardId: "card" }], events: [], outbox: [] };
    mkdirSync(path.join(data, "tasks"));
    writeFileSync(path.join(data, "tasks", "state.json"), JSON.stringify({ seq: 1, tasks: [task] }));
    const service = createTaskService({
      dataDir: () => data, agentInstalled: () => false, hosts: () => [], shellEnv: () => ({}), send: () => true, notify: () => {}, team: { noteTasks: () => {} },
    } as unknown as Parameters<typeof createTaskService>[0]);
    try {
      const request = (name: string, tool_use_id?: string) => ({
        tool_name: "Write", tool_use_id, tool_input: { file_path: `${cwd}${path.sep}${name}`, content: "같은 내용" },
      });
      const a = request(pathA, first);
      const b = request("a.js", second);
      const remaining = service.askPermission("card", a);
      const completed = service.askPermission("card", b);
      const cards = () => service.client.state().decisions;
      const [keep, close] = cards();
      expect(keep.tool?.detail).toBe("a.js\n+ 같은 내용");
      expect(close.tool?.detail).toBe(keep.tool?.detail);
      service.onHook("card", "running", event, undefined, structuredClone(b));
      expect(cards().map((d) => d.id)).toEqual([keep.id]);
      expect(await completed).toBeNull();
      expect(service.client.decide(keep.id, { option: "deny" })).toEqual({ ok: true });
      expect(await remaining).toMatchObject({ hookSpecificOutput: { decision: { behavior: "deny" } } });
    } finally {
      service.dispose();
    }
  });
});
