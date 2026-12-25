import { describe, expect, it } from "vitest";
import { asksToConfirm } from "../src/shared/confirm-screen.js";
import { SETTLE_MS, createStrayKeys } from "../src/shared/stray-keys.js";

describe("asksToConfirm", () => {
  it.each([
    ["Claude folder trust", " Do you trust the files in this folder?\n\n ❯ 1. Yes, proceed\n   2. No, exit\n\n Enter to confirm · Esc to exit"],
    ["Claude permission", "│ Do you want to proceed?\n│ ❯ 1. Yes\n│   2. Yes, and don't ask again"],
    ["Codex trust", "> You are in /tmp/a\n\n  Do you trust the contents of this directory?\n\n› 1. Yes, continue\n  2. No, quit\n\n  Press enter to continue"],
    ["Codex command", "  Would you like to run the following command?\n\n› 1. Yes, proceed (y)\n  2. No"],
    ["plain question", "Overwrite config? (y/N)"],
  ])("%s", (_name, screen) => expect(asksToConfirm(screen)).toBe(true));

  it.each([
    ["Claude's empty prompt", "╭───╮\n❯ \n╰───╯\n  ? for shortcuts"],
    ["text being written", "❯ sum.js를 고쳐줘\n  ⏵⏵ auto mode on"],
    ["Codex' prompt", "› Write tests for @filename\n\n  gpt · 80% context left"],
    ["a shell", "me@mac shop-web % npm test"],
    ["an answered question above a shell", " ❯ 1. Yes, proceed\n   2. No, exit\n Enter to confirm\ndone\nme@mac ~ % echo a"],
    ["the same with an empty command line", "Overwrite? (y/N) y\nme@mac:~$"],
  ])("not: %s", (_name, screen) => expect(asksToConfirm(screen)).toBe(false));

  it("looks at the end of the screen only", () => {
    expect(asksToConfirm(`Do you trust this folder?\n${"line\n".repeat(30)}❯ `)).toBe(false);
  });
});

describe("stray keys", () => {
  const at = () => {
    let now = 10_000;
    return { keys: createStrayKeys(() => now), pass: (ms: number) => (now += ms) };
  };

  it("refuses what is typed on while a question appears, for as long as the typing goes on", () => {
    const { keys, pass } = at();
    keys.appeared();
    for (let i = 0; i < 20; i++) {
      pass(150);
      expect(keys.refuse()).toBe(true);
    }
    pass(SETTLE_MS);
    expect(keys.refuse()).toBe(false);
    pass(50);
    expect(keys.refuse()).toBe(false);
  });

  it("lets a key through at once after a click, and when nothing new appeared", () => {
    const { keys, pass } = at();
    expect(keys.refuse()).toBe(false);
    keys.appeared();
    pass(10);
    keys.clicked();
    expect(keys.refuse()).toBe(false);
  });
});
