import { describe, expect, it } from "vitest";
import { approvalRisks } from "../src/shared/decisions";
import { toolCall } from "../electron/tasks/tool-call";

const call = (tool_name: string, tool_input: object) => toolCall({ tool_name, tool_input });

describe("toolCall", () => {
  it("shows a command as it is", () => {
    expect(call("Bash", { command: "npm test\nls", description: "x" })).toEqual({ tool: "Bash", target: "npm test\nls", detail: "npm test\nls" });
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
