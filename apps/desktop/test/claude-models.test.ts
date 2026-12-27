import { describe, expect, it } from "vitest";
import { parseClaudeInitModels } from "../electron/claude-models";
import {
  applyClaudeModelRows,
  claudeModelLabel,
  claudeModelOptionFor,
  claudeModelOptionsFromCli,
  type ClaudeCliModelRow,
} from "../src/renderer/claude-model-catalog";

const rows: ClaudeCliModelRow[] = [
  { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)" },
  { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus 5.6", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet 5.6" },
  { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable 5.2" },
  { value: "claude-opus-5-5", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5" },
  { value: "claude-haiku-4-5-20251001", resolvedModel: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5" },
  { value: "claude-opus-4-6", resolvedModel: "claude-opus-4-6", displayName: "Opus 4.6", supportedEffortLevels: ["low", "medium", "high", "max"] },
];

describe("parseClaudeInitModels", () => {
  it("reads models and version from the initialize response", () => {
    const parsed = parseClaudeInitModels({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "drift-models",
        response: {
          claude_code_version: "2.1.333",
          models: [
            { value: "opus", displayName: "Opus 5.5", resolvedModel: "claude-opus-5-5", supportedEffortLevels: ["low", 3] },
            { displayName: "no value" },
          ],
        },
      },
    });
    expect(parsed?.cliVersion).toBe("2.1.333");
    expect(parsed?.models).toEqual([
      { value: "opus", displayName: "Opus 5.5", resolvedModel: "claude-opus-5-5", description: undefined, supportedEffortLevels: ["low"] },
    ]);
  });

  it("ignores other stream lines", () => {
    expect(parseClaudeInitModels({ type: "system", subtype: "hook_started" })).toBeNull();
    expect(parseClaudeInitModels({ type: "control_response", response: { response: { models: [] } } })).toBeNull();
  });
});

describe("claudeModelOptionsFromCli", () => {
  it("puts the newest model of each family on top and the rest, opusplan, default under More", () => {
    const built = claudeModelOptionsFromCli(rows)!;
    expect(built.primary.map((o) => o.id)).toEqual([
      "opus",
      "sonnet",
      "fable",
      "claude-haiku-4-5-20251001",
    ]);
    expect(built.more.map((o) => o.id)).toEqual([
      "claude-opus-5-5",
      "claude-opus-4-6",
      "opusplan",
      "default",
    ]);
    expect(built.primary.find((o) => o.id === "fable")?.credits).toBe(true);
    expect(built.primary.find((o) => o.id === "opus")?.credits).toBeUndefined();
  });

  it("matches the statusline model to the most specific row", () => {
    applyClaudeModelRows(rows);
    expect(claudeModelOptionFor("claude-opus-5-6", "Opus 5.6")?.id).toBe("opus");
    expect(claudeModelOptionFor("claude-opus-5-5", "Opus 5.5")?.id).toBe("claude-opus-5-5");
    expect(claudeModelOptionFor("claude-haiku-4-5", "Haiku 4.5")?.id).toBe("claude-haiku-4-5-20251001");
    expect(claudeModelOptionFor("claude-opus-4-6", undefined)?.effortLevels).not.toContain("xhigh");
    expect(claudeModelLabel("opus")).toBe("Opus 5.6");
    expect(claudeModelLabel("unknown-x")).toBe("unknown-x");
  });

  it("lifts a pinned id above its family alias when it is newer (CLI 2.1.358)", () => {
    const built = claudeModelOptionsFromCli([
      { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)" },
      { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5" },
      { value: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", displayName: "Opus 5.6" },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5" },
      { value: "claude-sonnet-5-6", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet 5.6" },
      { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable 5.2" },
      { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5" },
      { value: "claude-fable-5-1", resolvedModel: "claude-fable-5-1", displayName: "Fable 5.1" },
      { value: "claude-opus-4-8", resolvedModel: "claude-opus-4-8", displayName: "Opus 4.8" },
    ])!;
    expect(built.primary.map((o) => o.label)).toEqual(["Opus 5.6", "Sonnet 5.6", "Fable 5.2", "Haiku 5.5"]);
    expect(built.more.map((o) => o.id)).toEqual([
      "opus",
      "sonnet",
      "claude-fable-5-1",
      "claude-opus-4-8",
      "opusplan",
      "default",
    ]);
  });

  it("keeps the built-in rows when the CLI gives nothing", () => {
    expect(claudeModelOptionsFromCli([])).toBeNull();
  });
});
