import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mainWorktree } from "../electron/tasks/worktree";
import { normalizeSettings, ownProjects, projectKey, projectOf } from "../src/shared/task-core";
import { mergeSettings } from "../src/shared/settings-merge";

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stdio: "pipe" });

describe("the project of a folder", () => {
  it("a worktree counts to the repository's main folder, also from a folder within it", async () => {
    const top = realpathSync(mkdtempSync(path.join(tmpdir(), "drift-proj-")));
    const app = path.join(top, "app");
    mkdirSync(path.join(app, "web"), { recursive: true });
    git(app, "init", "-q");
    writeFileSync(path.join(app, "web/a"), "1");
    git(app, "add", "-A");
    git(app, "commit", "-qm", "1");
    git(app, "worktree", "add", "-q", path.join(top, "wt"));
    expect(await mainWorktree(path.join(top, "wt"))).toBe(app);
    expect(await mainWorktree(path.join(top, "wt/web"))).toBe(path.join(app, "web"));
    expect(await mainWorktree(app)).toBeNull();
    expect(await mainWorktree(top)).toBeNull();
  });

  it("joined folders are one project, a folder is in one project only, and other settings survive", () => {
    const s = normalizeSettings({ projects: { "/a": { name: "A", also: ["/b", "/a", 3] }, "/b": { name: "B" }, "/c": { also: ["/b", "/a"] } } });
    expect(s.projects["/a"]).toEqual({ name: "A", also: ["/b"] });
    expect(s.projects["/c"].also).toBeUndefined();
    expect(projectKey(s.projects, "/b")).toBe("/a");
    expect(ownProjects(s.projects)).toEqual(["/a", "/c"]);
    // Taken out again: B is there as it was.
    const next = structuredClone(s);
    delete next.projects["/a"].also;
    const merged = mergeSettings(s, s, next);
    expect(merged.projects["/a"].also).toBeUndefined();
    expect(merged.projects["/b"].name).toBe("B");
  });

  it("the chosen project counts before the folder", () => {
    expect(projectOf({ projectDir: "/wt", home: "/a" })).toBe("/a");
    expect(projectOf({ projectDir: "/wt", home: "/a", project: "/p" })).toBe("/p");
  });
});
