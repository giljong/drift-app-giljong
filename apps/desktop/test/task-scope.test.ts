import { describe, expect, it } from "vitest";
import type { TreeSnapshot } from "../src/shared/task-core";
import { joined, repoOf, scopeOf, versionsOf } from "../src/shared/task-scope";

const snap = (repos: string[], git = false): TreeSnapshot => ({ git, head: git ? "h0" : "", files: {}, ...(git ? { branch: "main" } : {}), repos: Object.fromEntries(repos.map((r) => [r, { git: true, head: `h-${r}`, branch: `b-${r}`, files: { x: "1" } }])) });
const scope = (o: Partial<Parameters<typeof scopeOf>[1]> = {}) => ({ top: "/dev", dir: "/dev", before: snap(["a", "b", "a.wt/t7"]), now: snap(["a", "b", "a.wt/t7"]), named: [], others: [], ...o });

describe("whose changes these are", () => {
  it("joins paths that go up", () => {
    expect(joined("/dev/app", "../app-wt/a.ts")).toBe("/dev/app-wt/a.ts");
    expect(joined("C:\\dev\\app", "src\\a.ts")).toBe("C:/dev/app/src/a.ts");
    expect(joined("/dev", "/else/x")).toBe("/else/x");
    expect(repoOf(snap(["a", "a/inner"]), "a/inner/x.ts")).toBe("a/inner");
  });
  it("takes everything in the folder while no report names a place", () => {
    expect(scopeOf(["a/x.ts", "b/y.ts", "n.md"], scope())).toMatchObject({ files: ["a/x.ts", "b/y.ts", "n.md"], left: [] });
  });
  it("keeps to the repositories a report names, and says which others changed", () => {
    const s = scope({ named: ["src/x.ts"] });
    expect(scopeOf(["a.wt/t7/src/x.ts", "a.wt/t7/src/more.ts", "b/y.ts"], s)).toMatchObject({ files: ["a.wt/t7/src/more.ts", "a.wt/t7/src/x.ts"], left: ["b"] });
    // A bare name could be in any of them.
    expect(scopeOf(["a/README.md", "b/README.md"], scope({ named: ["README.md"] })).files).toHaveLength(2);
    expect(scopeOf(["a/README.md", "b/README.md"], scope({ named: ["/dev/a"] }))).toMatchObject({ files: ["a/README.md"], left: ["b"] });
  });
  it("leaves out the folders of other tasks, unless this one says it worked there", () => {
    expect(scopeOf(["a/x.ts", "b/y.ts"], scope({ others: ["/dev/b"] }))).toMatchObject({ files: ["a/x.ts"], left: [] });
    expect(scopeOf(["b/y.ts"], scope({ others: ["/dev/b"], named: ["b/y.ts"] })).files).toEqual(["b/y.ts"]);
    // A project of its own that merely lies within: only what is named, a submodule always.
    const inner = (kind: "module" | "ignored" | "loose") => ({ ...snap(["cache/b"], true), inner: true as const, repos: { "cache/b": { ...snap(["x"]).repos!.x!, kind } } });
    const near = (kind: "module" | "ignored" | "loose", named: string[] = []) => scopeOf(["main.ts", "cache/b/main.ts"], scope({ top: "/dev/a", dir: "/dev/a", before: inner(kind), now: inner(kind), named })).files;
    expect([near("ignored"), near("loose"), near("module"), near("ignored", ["cache/b/main.ts"])].map((f) => f.length)).toEqual([1, 1, 2, 2]);
    // A bare name of a repository is its folder; the same end of a path as in the folder itself is not.
    const at = (all: string[], named: string[], more: object = {}) => scopeOf(all, scope({ top: "/dev/a", dir: "/dev/a", before: { ...inner("loose"), repos: { own: inner("loose").repos["cache/b"], "cache/b": inner("ignored").repos["cache/b"] } }, now: { ...inner("loose"), repos: { own: inner("loose").repos["cache/b"], "cache/b": inner("ignored").repos["cache/b"] } }, named, ...more })).files;
    expect(at(["own/src/x.ts"], ["own/"])).toEqual(["own/src/x.ts"]);
    expect(at(["cache/b/src/x.ts", "src/x.ts"], ["src/x.ts"])).toEqual(["src/x.ts"]);
    expect(at(["cache/b/src/x.ts"], ["src/x.ts"], { seen: ["src/x.ts"] })).toEqual([]);
    expect(at(["cache/b/src/x.ts"], ["src/x.ts"])).toEqual(["cache/b/src/x.ts"]);
    // Once spoken of, all of it counts.
    expect(at(["cache/b/other.ts"], ["cache/b/x.ts"])).toEqual([]);
    expect(at(["cache/b/other.ts"], ["cache/b/x.ts"], { repos: ["cache/b"] })).toEqual(["cache/b/other.ts"]);
    // The same file lies in both: the end of a path alone does not claim somebody else's.
    expect(scopeOf(["a/src/x.ts", "b/src/x.ts"], scope({ others: ["/dev/b"], named: ["src/x.ts"] })).files).toEqual(["a/src/x.ts"]);
    // A task in the folder above does not take this one's files away.
    expect(scopeOf(["x.ts"], scope({ top: "/dev/a", dir: "/dev/a", others: ["/dev"], now: snap([], true) })).files).toEqual(["x.ts"]);
  });
  it("understands a name with steps back in it", () => {
    const inner = { ...snap([], true), repos: { "cache/lib": { ...snap(["x"]).repos!.x!, kind: "ignored" as const } } };
    for (const [dir, name] of [["/dev/a/app", "./../cache/lib/src/a.py"], ["/dev/a/app", "src/../../cache/lib/src/a.py"], ["/dev/a", "app/../cache/lib/src/a.py"]] as const)
      expect(scopeOf(["cache/lib/src/a.py"], scope({ top: "/dev/a", dir, before: inner, now: inner, named: [name] })).files, name).toEqual(["cache/lib/src/a.py"]);
  });
  it("counts another worktree when it is new or named, and speaks of it only when nothing else changed", () => {
    const was = snap(["../old"], true);
    const s = scope({ top: "/dev/a", dir: "/dev/a", before: was, now: snap(["../old", "../new"], true) });
    expect(scopeOf(["x.ts", "../old/y.ts", "../new/z.ts"], s)).toMatchObject({ files: ["../new/z.ts", "x.ts"], left: [] });
    expect(scopeOf(["../old/y.ts"], s)).toMatchObject({ files: [], left: ["../old"] });
    expect(scopeOf(["../old/src/y.ts"], { ...s, named: ["/dev/old/src/y.ts"] }).files).toEqual(["../old/src/y.ts"]);
  });
  it("names the version of each repository that a review covers", () => {
    expect(versionsOf(snap(["a", "b"]), ["a/x.ts", "n.md"])).toEqual([{ repo: "a", branch: "b-a", head: "h-a", dirty: 1 }]);
    expect(versionsOf(snap([], true), ["x.ts"])).toEqual([{ repo: "", branch: "main", head: "h0", dirty: 0 }]);
  });
});
