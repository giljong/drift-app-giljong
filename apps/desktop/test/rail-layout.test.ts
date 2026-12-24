import { describe, expect, it } from "vitest";
import { DEFAULT_LAYOUT, moveTab, normalizeLayout } from "../src/renderer/rail-layout";

describe("normalizeLayout", () => {
  it("falls back to the default for bad input", () => {
    expect(normalizeLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(normalizeLayout("x")).toEqual(DEFAULT_LAYOUT);
  });
  it("keeps a saved order", () => {
    const l = normalizeLayout({
      rail: ["files", "sessions"],
      more: ["inbox", "projects", "flows", "automations", "journal", "meetings"],
    });
    expect(l.rail).toEqual(["files", "sessions", "team"]);
    expect(l.more[0]).toBe("inbox");
  });
  it("drops unknown and duplicate ids", () => {
    const l = normalizeLayout({ rail: ["files", "files", "nope", 3], more: ["files", "flows"] });
    expect(l.rail.filter((x) => x === "files")).toHaveLength(1);
    expect(l.more).not.toContain("files");
    expect([...l.rail, ...l.more]).not.toContain("nope");
  });
  it("puts tabs missing from an older save back where they default to", () => {
    const l = normalizeLayout({ rail: ["sessions"], more: ["journal"] });
    expect(l.rail).toEqual(["sessions", "team", "inbox", "projects", "files"]);
    expect(l.more).toEqual(["journal", "flows", "automations", "meetings"]);
    expect(new Set([...l.rail, ...l.more]).size).toBe(9);
  });
});

describe("moveTab", () => {
  it("reorders within the rail", () => {
    const l = moveTab(DEFAULT_LAYOUT, "files", "rail", 0);
    expect(l.rail).toEqual(["files", "team", "inbox", "sessions", "projects"]);
  });
  it("moves from the rail into the popover at a position", () => {
    const l = moveTab(DEFAULT_LAYOUT, "inbox", "more", 1);
    expect(l.rail).not.toContain("inbox");
    expect(l.more).toEqual(["flows", "inbox", "automations", "journal", "meetings"]);
  });
  it("moves from the popover onto the rail", () => {
    const l = moveTab(DEFAULT_LAYOUT, "journal", "rail", 5);
    expect(l.rail).toEqual(["team", "inbox", "sessions", "projects", "files", "journal"]);
    expect(l.more).not.toContain("journal");
  });
  it("clamps an out-of-range index and never duplicates a tab", () => {
    const l = moveTab(DEFAULT_LAYOUT, "flows", "more", 99);
    expect(l.more.at(-1)).toBe("flows");
    expect([...l.rail, ...l.more]).toHaveLength(9);
  });
});
