import type { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import { installXtermPaintFix } from "../src/renderer/xterm-paint";

describe("terminal painting", () => {
  it("skips the repaint for a selection that does not exist, and clears one that did", () => {
    const calls: unknown[][] = [];
    const rs = { handleSelectionChanged: (...a: unknown[]) => void calls.push(a) };
    installXtermPaintFix({ _core: { _renderService: rs } } as unknown as Terminal);
    rs.handleSelectionChanged(undefined, undefined, false);
    expect(calls).toHaveLength(0);
    rs.handleSelectionChanged([0, 1], [4, 1], false);
    rs.handleSelectionChanged([0, 1], [4, 1], false); // scrolled: it has to move
    rs.handleSelectionChanged(undefined, undefined, false); // cleared: it has to go
    rs.handleSelectionChanged(undefined, undefined, false);
    expect(calls).toHaveLength(3);
  });

  it("leaves a terminal alone whose internals have changed", () => {
    expect(() => installXtermPaintFix({} as Terminal)).not.toThrow();
  });
});
