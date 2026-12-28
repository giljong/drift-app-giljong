import { Script } from "node:vm";
import { describe, expect, it } from "vitest";
import { DRIFT_SYSTEM_PROMPT, MCP_SESSIONS_SOURCE } from "../electron/claude-host";

describe("Drift MCP server script", () => {
  it("parses (a quoting slip here breaks every drift MCP tool)", () => {
    expect(() => new Script(MCP_SESSIONS_SOURCE)).not.toThrow();
  });
});

describe("Drift system prompt for Claude cards", () => {
  it("stays one line with no single quotes, so the shell passes it as one argument", () => {
    expect(DRIFT_SYSTEM_PROMPT).not.toMatch(/[\r\n']/);
  });

  it("asks the user which QA tool to use instead of picking one", () => {
    expect(DRIFT_SYSTEM_PROMPT).toContain("ask them which way to do it");
    expect(DRIFT_SYSTEM_PROMPT).toContain("web_*");
  });
});
