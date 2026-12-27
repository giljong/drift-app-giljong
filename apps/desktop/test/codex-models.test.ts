import { describe, expect, it, vi } from "vitest";
import { createModelStore } from "../electron/model-store";
import { codexModelCommand, detectCodexModel, parseCodexModels } from "../src/shared/codex-models";

const efforts = (...xs: string[]) => xs.map((reasoningEffort) => ({ reasoningEffort, description: "" }));
const MODELS = parseCodexModels({
  data: [
    { id: "gpt-6-luna", model: "gpt-6-luna", displayName: "GPT-6-Luna", hidden: false, supportedReasoningEfforts: efforts("low", "medium", "high"), defaultReasoningEffort: "medium" },
    { id: "gpt-5.6-luna", model: "gpt-5.6-luna", displayName: "GPT-5.6-Luna", hidden: true, supportedReasoningEfforts: efforts("low", "medium", "high"), defaultReasoningEffort: "medium" },
    { id: "bad", model: "x\r/quit", displayName: "Bad" },
    { displayName: "no id" },
  ],
});
/** Bottom of a real Codex 0.180.0 screen. */
const screen = (footer: string, hint = "  ← for agents · ? for shortcuts") =>
  `• Model changed to gpt-5.6-luna low for this session only\n${"─".repeat(40)}\n› Ask Codex to do anything\n${"─".repeat(40)}\n${footer}\n${hint}\n\n`;

describe("parseCodexModels", () => {
  it("keeps usable rows, with the name Codex shows in its footer", () => {
    expect(MODELS.map((m) => [m.id, m.label, !!m.hidden])).toEqual([
      ["gpt-6-luna", "GPT-6 Luna", false],
      ["gpt-5.6-luna", "GPT-5.6 Luna", true],
    ]);
    expect(MODELS[0]).toMatchObject({ efforts: ["low", "medium", "high"], defaultEffort: "medium" });
  });
  it("answers an empty list for anything else", () => {
    expect(parseCodexModels(undefined)).toEqual([]);
    expect(parseCodexModels({ data: "x" })).toEqual([]);
  });
});

describe("detectCodexModel", () => {
  it("reads model and effort from the footer", () => {
    expect(detectCodexModel(screen("  GPT-5.6 Luna high · /tmp/work"), MODELS)).toEqual({ id: "gpt-5.6-luna", label: "GPT-5.6 Luna", effort: "high" });
  });
  it("`default` is the model's default effort; flags after it are ignored", () => {
    expect(detectCodexModel(screen("  GPT-6 Luna default fast · /tmp/work · hello"), MODELS)?.effort).toBe("medium");
  });
  it("reads it while a message is typed (no hint line, or a queue hint)", () => {
    expect(detectCodexModel(screen("  GPT-6 Luna low · /tmp", ""), MODELS)?.effort).toBe("low");
    expect(detectCodexModel(screen("  GPT-6 Luna low · /tmp", "  tab to queue message"), MODELS)?.effort).toBe("low");
  });
  it("null when a dialog covers the prompt", () => {
    expect(detectCodexModel("  8. GPT-6 Luna   Fast model\n› GPT-5.6 Luna (current)\n↓\n  enter select · esc back", MODELS)).toBeNull();
    expect(detectCodexModel("", MODELS)).toBeNull();
  });
  it("null for a model that is not in the list", () => {
    expect(detectCodexModel(screen("  GPT-6 Sol high · /tmp"), MODELS)).toBeNull();
  });
});

describe("codexModelCommand", () => {
  it("passes the effort, or the model's default when it does not support it", () => {
    expect(codexModelCommand(MODELS[0], "high")).toBe("/model gpt-6-luna --reasoning=high");
    expect(codexModelCommand(MODELS[0], "ultra")).toBe("/model gpt-6-luna --reasoning=medium");
    expect(codexModelCommand({ id: "m", label: "M", efforts: [] }, "high")).toBe("/model m");
  });
});

describe("createModelStore", () => {
  it("asks once for parallel calls, caches a list, and retries after a failure", async () => {
    const query = vi.fn().mockResolvedValueOnce([]).mockResolvedValue(MODELS);
    const store = createModelStore(query);
    expect(await Promise.all([store.get(), store.get()])).toEqual([[], []]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(await store.get()).toEqual(MODELS);
    await store.get();
    expect(query).toHaveBeenCalledTimes(2);
  });
});
