import { describe, expect, it } from "vitest";
import { inFolderProject, inTeamProject, type TeamLinks } from "../src/shared/board-scope.js";

const of: Record<string, string> = { "team:1": "pay", "team:2": "help", "team:3": "" };
const links: TeamLinks = {
  projectOf: (e) => of[e] ?? null,
  dirs: (p) => new Set(p === "pay" ? ["/shop"] : p === "help" ? ["/faq"] : []),
};
const pay = (c: Parameters<typeof inTeamProject>[0]) => inTeamProject(c, "pay", links);

describe("cards of a team project", () => {
  it("shows tasks and sessions that came from its team tasks, and no others", () => {
    expect(pay({ entry: "team:1", dir: "/shop" })).toBe(true);
    expect(pay({ entry: "team:2", dir: "/shop" })).toBe(false);
    expect(pay({ entry: "team:3", dir: "/shop" })).toBe(false);
    expect(pay({ entry: "team:gone", dir: "/shop" })).toBe(false);
    // A personal task in the same folder is the user's own.
    expect(pay({ entry: "", dir: "/shop" })).toBe(false);
  });

  it("shows free terminals by folder or by where they were opened", () => {
    expect(pay({ entry: null, dir: "/shop" })).toBe(true);
    expect(pay({ entry: null, dir: "/faq" })).toBe(false);
    expect(pay({ entry: null, dir: "" })).toBe(false);
    expect(pay({ entry: null, dir: "", owner: "pay" })).toBe(true);
    expect(pay({ entry: null, dir: "/shop", owner: "help" })).toBe(false);
    expect(pay({ entry: null, dir: null })).toBe(true);
  });
});

describe("cards of a personal project", () => {
  it("goes by folder; notes of a team project show only where that project works", () => {
    expect(inFolderProject({ entry: null, dir: "/shop" }, "/shop", links)).toBe(true);
    expect(inFolderProject({ entry: "team:2", dir: "/faq" }, "/shop", links)).toBe(false);
    expect(inFolderProject({ entry: null, dir: null }, "/shop", links)).toBe(true);
    expect(inFolderProject({ entry: null, dir: null, owner: "pay" }, "/shop", links)).toBe(true);
    expect(inFolderProject({ entry: null, dir: null, owner: "help" }, "/shop", links)).toBe(false);
  });
});
