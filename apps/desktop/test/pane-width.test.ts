import { expect, it } from "vitest";
import { keptWidth } from "../src/renderer/pane-width";

it("a drag in a small window does not take away the width chosen in a large one", () => {
  expect(keptWidth(250, 400, 300)).toBe(250);
  // Pushed against the end of the room: only that much could be shown.
  expect(keptWidth(420, 220, 400)).toBe(400);
  expect(keptWidth(420, 220, 200)).toBe(220);
  // Made narrower on purpose.
  expect(keptWidth(200, 220, 400)).toBe(200);
});
