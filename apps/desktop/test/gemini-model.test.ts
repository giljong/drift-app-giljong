import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAgentCommand } from "../electron/agent-cli";
import { GEMINI_MODELS, geminiModelLabel, isGeminiModel, parseGeminiModels } from "../src/shared/gemini-models";
import { createGeminiWatch, plainTerminalText } from "../src/renderer/gemini-watch";

const TITLE = "\x1b]2;\u2726  Working\u2026 (proj)   \x07";

describe("gemini --model", () => {
  it("lets only plain model names through to the command line", () => {
    expect(isGeminiModel("gemini-3-flash-preview")).toBe(true);
    expect(isGeminiModel("x'; rm")).toBe(false);
    const cmd = buildAgentCommand({ agent: "gemini", cliPath: "/bin/gemini", hookCommand: "h", extraArgs: ["--model", "gemini-3-flash-preview"], platform: "darwin" });
    expect(cmd).toBe(`'/bin/gemini' '--model' 'gemini-3-flash-preview'`);
  });
});

describe("gemini model list", () => {
  it("reads `gemini models list -o json`, with the public id of internal variants", () => {
    const out = `note\n${JSON.stringify([
      { modelId: "auto", name: "Auto" },
      { modelId: "gemini-3.1-pro-preview-customtools", name: "gemini-3.1-pro-preview" },
      { modelId: "gemini-3.5-flash-lite", name: "gemini-3.5-flash-lite" },
      { modelId: "x; rm", name: "bad" },
      null,
    ])}`;
    expect(parseGeminiModels(out)).toEqual([
      { id: "auto", label: "Auto" },
      { id: "gemini-3.1-pro-preview", label: "3.1 Pro" },
      { id: "gemini-3.5-flash-lite", label: "3.5 Flash-Lite" },
    ]);
    expect(parseGeminiModels("error")).toEqual([]);
  });
  it("names the built-in rows the same way", () => {
    for (const m of GEMINI_MODELS) expect(geminiModelLabel(m.id)).toBe(m.label);
  });
});

describe("gemini watch", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  function setup() {
    const slow: boolean[] = [];
    const models: string[] = [];
    const w = createGeminiWatch({
      slowMs: 30_000,
      onSlow: (_id, s) => slow.push(s),
      onModel: (_id, m) => models.push(m),
    });
    return { w, slow, models };
  }

  it("strips window titles and colors", () => {
    expect(plainTerminalText(`${TITLE}\x1b[38;2;1;2;3mhi\x1b[0m`)).toBe("hi");
  });

  it("reports slow while only the spinner and the title change", () => {
    const { w, slow } = setup();
    w.noteHook("c", "BeforeAgent");
    w.noteOutput("c", `${TITLE}\x1b[2K Thinking... (esc to cancel, 9s)`);
    // The title arrives in two chunks.
    w.noteOutput("c", TITLE.slice(0, 12));
    w.noteOutput("c", TITLE.slice(12));
    vi.advanceTimersByTime(30_000);
    expect(slow).toEqual([true]);
    w.noteOutput("c", "\x1b[35m\u2726 \x1b[0mOK");
    expect(slow).toEqual([true, false]);
  });

  it("an answer or another hook ends the wait", () => {
    const { w, slow } = setup();
    w.noteHook("c", "BeforeAgent");
    w.noteOutput("c", "\u2726 OK");
    w.noteHook("d", "BeforeAgent");
    w.noteHook("d", "BeforeTool");
    vi.advanceTimersByTime(60_000);
    expect(slow).toEqual([]);
  });

  it("reads the confirmed model once, also across chunks", () => {
    const { w, models } = setup();
    w.noteOutput("c", "Model set to gemini-3-fl");
    w.noteOutput("c", "ash-preview\r\n");
    w.noteOutput("c", "more");
    w.noteOutput("c", "Model set to something-else \r\n");
    expect(models).toEqual(["gemini-3-flash-preview"]);
  });
});
