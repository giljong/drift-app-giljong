import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTerminalOutput } from "../src/renderer/terminal-output";

describe("createTerminalOutput", () => {
  let focused = "";
  const write = vi.fn();
  const make = () => createTerminalOutput({ write, isFocused: (id) => id === focused });
  beforeEach(() => {
    vi.useFakeTimers();
    write.mockReset();
    focused = "";
  });
  afterEach(() => void vi.useRealTimers());

  it("writes the focused terminal at once", () => {
    focused = "a";
    make().push("a", "x");
    expect(write.mock.calls).toEqual([["a", "x"]]);
  });

  it("joins other terminals' output in order, without waiting for a pause", () => {
    const out = make();
    for (let i = 0; i < 5; i++) {
      out.push("a", String(i));
      vi.advanceTimersByTime(10);
    }
    expect(write.mock.calls).toEqual([["a", "0123"]]);
    vi.advanceTimersByTime(33);
    expect(write.mock.calls).toEqual([["a", "0123"], ["a", "4"]]);
  });

  it("keeps the order when a terminal gains focus", () => {
    const out = make();
    out.push("a", "1");
    focused = "a";
    out.push("a", "2");
    vi.advanceTimersByTime(100);
    expect(write.mock.calls).toEqual([["a", "12"]]);
  });

  it("drops a closed terminal's output", () => {
    const out = make();
    out.push("a", "1");
    out.forget("a");
    vi.advanceTimersByTime(100);
    expect(write).not.toHaveBeenCalled();
  });
});
