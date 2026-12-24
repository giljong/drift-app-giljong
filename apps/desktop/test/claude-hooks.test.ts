import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractEditedFile,
  extractHookEvent,
  isStrayHookAfterStop,
  mapHookToStatus,
} from "../electron/claude-hooks";

describe("mapHookToStatus", () => {
  it.each([
    ["Notification", "waiting"],
    ["PermissionRequest", "waiting"],
    ["Stop", "done"],
    ["SessionEnd", "done"],
    ["UserPromptSubmit", "running"],
    ["PreToolUse", "running"],
    ["PostToolUse", "running"],
    ["SomethingNew", "running"],
  ] as const)("%s → %s", (event, status) => {
    expect(mapHookToStatus(event)).toBe(status);
  });
});

describe("isStrayHookAfterStop", () => {
  it("ignores running hooks after a finished turn", () => {
    expect(isStrayHookAfterStop("done", "running", "PostToolUse")).toBe(true);
    expect(isStrayHookAfterStop("error", "running", "SubagentStop")).toBe(true);
  });
  it("lets a new prompt or tool call restart the card", () => {
    expect(isStrayHookAfterStop("done", "running", "UserPromptSubmit")).toBe(false);
    expect(isStrayHookAfterStop("done", "running", "PreToolUse")).toBe(false);
  });
  it("never ignores while running or for non-running statuses", () => {
    expect(isStrayHookAfterStop("running", "running", "PostToolUse")).toBe(false);
    expect(isStrayHookAfterStop("done", "waiting", "Notification")).toBe(false);
    expect(isStrayHookAfterStop(undefined, "running", "PostToolUse")).toBe(false);
  });
});

describe("extractHookEvent", () => {
  it("reads hook_event_name, then event, then type", () => {
    expect(extractHookEvent({ hook_event_name: "Stop" })).toBe("Stop");
    expect(extractHookEvent({ event: "x" })).toBe("x");
    expect(extractHookEvent({ type: "y" })).toBe("y");
    expect(extractHookEvent("nope")).toBe("unknown");
  });
});

describe("extractEditedFile", () => {
  it("returns the absolute file of an edit tool", () => {
    expect(
      extractEditedFile("PostToolUse", {
        tool_name: "Edit",
        tool_input: { file_path: "/repo/a.ts" },
      })
    ).toBe(path.normalize("/repo/a.ts"));
  });
  it("resolves relative paths against cwd", () => {
    expect(
      extractEditedFile("PostToolUse", {
        tool_name: "Write",
        cwd: "/repo",
        tool_input: { file_path: "src/b.ts" },
      })
    ).toBe(path.resolve("/repo", "src/b.ts"));
  });
  it("ignores non-edit tools and other events", () => {
    expect(
      extractEditedFile("PostToolUse", { tool_name: "Bash", tool_input: { file_path: "/x" } })
    ).toBeUndefined();
    expect(
      extractEditedFile("PreToolUse", { tool_name: "Edit", tool_input: { file_path: "/x" } })
    ).toBeUndefined();
  });
});
