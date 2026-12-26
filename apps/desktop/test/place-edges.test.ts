import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SavedSession } from "@drift/core";
import { createSshPlace, remoteDir } from "../electron/tasks/place";
import { again, asOld, dir, far, git, local, place, put, read, session, shim, ssh, there, twoComputers } from "./place-world";

describe.skipIf(process.platform === "win32")("files that git does not see as they are", { timeout: 30_000 }, () => {
  twoComputers();

  it("goes by its own note when the connection is written in another way", async () => {
    await place().push();
    put(there(), "a.txt", "agent\n");
    writeFileSync(path.join(there(), ".git/refs/drift/done.lock"), "");
    expect(await place().pull()).toMatchObject({ ok: true });
    rmSync(path.join(there(), ".git/refs/drift/done.lock"));
    put(local, "a.txt", "turned back\n");
    const same = createSshPlace({ session: { ...session, port: 2200 } as SavedSession, dir: remoteDir(undefined, "t1"), local, ssh });
    expect(await same.pull({})).toMatchObject({ ok: true });
    expect(read(local, "a.txt")).toBe("turned back\n");
  });

  it("changes nothing here when it cannot write down that it did", async () => {
    const p = place();
    const { id } = (await p.push()) as { id: string };
    put(there(), "a.txt", "agent\n");
    const lock = path.join(local, ".git/refs/drift", `${id}.lock`);
    writeFileSync(lock, "");
    expect(await p.pull()).toMatchObject({ error: "failed" });
    expect(read(local, "a.txt")).toContain("one");
    rmSync(lock);
    expect(await p.pull()).toMatchObject({ ok: true });
    expect(read(local, "a.txt")).toBe("agent\n");
  });

  it("ends a removal that was cut off, before or after it was looked through", async () => {
    const p = place();
    const { id } = (await p.push()) as { id: string };
    renameSync(there(), `${there()}.gone`);
    put(`${there()}.gone`, "late.txt", "late");
    expect(await p.remove({ id })).toEqual({ ok: true });
    expect(read(local, "late.txt")).toBe("late");
    expect(existsSync(`${there()}.gone`)).toBe(false);
    const q = place();
    const again = (await q.push()) as { id: string };
    // Only a part of it was removed: what is missing was not deleted by the agent.
    renameSync(there(), `${there()}.${again.id}.del`);
    rmSync(path.join(`${there()}.${again.id}.del`, "a.txt"));
    writeFileSync(path.join(`${there()}.${again.id}.del`, ".git/drift-at"), "");
    // Somebody wrote into it since: that is not known here.
    await new Promise((r) => setTimeout(r, 20));
    put(`${there()}.${again.id}.del`, "only.txt", "mine");
    expect(await place().remove({ id: again.id })).toMatchObject({ error: "left_over", text: expect.stringContaining(".del") });
    expect(read(`${there()}.${again.id}.del`, "only.txt")).toBe("mine");
    // Also when it is an old file that was moved there.
    utimesSync(path.join(`${there()}.${again.id}.del`, "only.txt"), 1, 1);
    expect(await place().remove({ id: again.id })).toMatchObject({ error: "left_over" });
    rmSync(path.join(`${there()}.${again.id}.del`, "only.txt"));
    expect(await place().remove({ id: again.id })).toEqual({ ok: true });
    expect(existsSync(`${there()}.${again.id}.del`)).toBe(false);
    expect(read(local, "a.txt")).toContain("one");
  });

  it("sees files that git was told not to look at", async () => {
    const p = place();
    await p.push();
    execFileSync("git", ["-C", there(), "update-index", "--assume-unchanged", "a.txt"]);
    put(there(), "a.txt", "agent\n");
    expect(await p.pull()).toMatchObject({ ok: true });
    expect(read(local, "a.txt")).toBe("agent\n");
    git("update-index", "--skip-worktree", "a.txt");
    put(local, "a.txt", "mine\n");
    expect(await p.push()).toMatchObject({ ok: true });
    expect(read(there(), "a.txt")).toBe("mine\n");
  });

  it("writes over no file that git leaves out", async () => {
    put(local, "secret", "mine");
    const p = place();
    await p.push();
    put(there(), ".gitignore", "");
    put(there(), "secret", "theirs");
    expect(await p.pull()).toMatchObject({ error: "both_changed", text: "secret" });
    expect(read(local, "secret")).toBe("mine");
    rmSync(path.join(local, "secret"));
    expect(await p.pull()).toMatchObject({ ok: true });
    expect(read(local, "secret")).toBe("theirs");
    // The other way round, in a folder that is left out as a whole.
    put(local, ".gitignore", "out/\n");
    await p.push();
    put(there(), "out/x.txt", "theirs");
    put(local, ".gitignore", "");
    put(local, "out/x.txt", "mine");
    expect(await p.push()).toMatchObject({ error: "both_changed", text: "out/x.txt" });
    expect(read(there(), "out/x.txt")).toBe("theirs");
    put(local, "out/y.txt", "new");
    rmSync(path.join(local, "out/x.txt"));
    expect(await p.push()).toMatchObject({ ok: true });
    expect(read(there(), "out/y.txt")).toBe("new");
  });

  it("does not leave behind what is in a repository of its own", async () => {
    const p = place();
    await p.push();
    const inner = path.join(there(), "inner");
    execFileSync("git", ["init", "-q", inner]);
    put(inner, "x.txt", "x");
    const own = (...a: string[]) => execFileSync("git", ["-C", inner, "-c", "user.name=a", "-c", "user.email=a@a", ...a]);
    own("add", "-A");
    own("commit", "-qm", "x");
    expect(await p.pull()).toMatchObject({ error: "submodule", text: "inner" });
    expect(await p.remove()).toMatchObject({ error: "submodule" });
    expect(read(inner, "x.txt")).toBe("x");
  });

  it("carries a name of which only the case changed", async () => {
    const p = place();
    await p.push();
    renameSync(path.join(there(), "a.txt"), path.join(there(), "A.txt"));
    expect(await p.pull()).toMatchObject({ ok: true });
    expect(readdirSync(local).filter((f) => /^a\.txt$/i.test(f))).toEqual(["A.txt"]);
    expect(read(local, "A.txt")).toContain("one");
    renameSync(path.join(local, "A.txt"), path.join(local, "a.TXT"));
    expect(await p.push()).toMatchObject({ ok: true });
    expect(readdirSync(there()).filter((f) => /^a\.txt$/i.test(f))).toEqual(["a.TXT"]);
  });

  it("does not take a submodule that is not filled for one that was removed", async () => {
    const c = git("rev-parse", "HEAD");
    git("update-index", "--add", "--cacheinfo", `160000,${c},module`);
    writeFileSync(`${local}/.gitmodules`, '[submodule "module"]\n\tpath = module\n\turl = ./x\n');
    git("add", ".gitmodules");
    git("commit", "-qm", "module");
    git("checkout", "-q", "--", ".");
    execFileSync("mkdir", ["-p", `${local}/module`]);
    const p = place();
    expect(await p.push()).toMatchObject({ ok: true });
    execFileSync("git", ["-C", there(), "config", "core.ignorecase", "true"]);
    expect(await p.pull()).toMatchObject({ ok: true });
    expect(git("ls-files", "module")).toBe("module");
    expect(git("status", "--porcelain")).toBe("");
  });

  it.each(["pull", "push"] as const)("keeps an ignored file that another spelling or a folder would replace (%s)", async (way) => {
    const p = place();
    await p.push();
    const [from, to] = way === "pull" ? [there(), local] : [local, there()];
    execFileSync("git", ["-C", there(), "config", "core.ignorecase", "true"]);
    git("config", "core.ignorecase", "true");
    put(to, "secret", "mine");
    put(to, ".git/info/exclude", ".box/\n");
    put(to, ".box/deep", "mine");
    put(from, ".gitignore", "");
    put(from, "SECRET", "other");
    expect(await p[way]()).toMatchObject({ error: "both_changed" });
    rmSync(path.join(from, "SECRET"));
    put(from, ".box/deep/file", "other");
    expect(await p[way]()).toMatchObject({ error: "both_changed" });
    expect([read(to, "secret"), read(to, ".box/deep")]).toEqual(["mine", "mine"]);
  });

  it("does not take over another copy that stands in the place of the known one", async () => {
    const p = place();
    const { id } = (await p.push()) as { id: string };
    writeFileSync(path.join(there(), ".git/drift-work"), "");
    put(there(), "a.txt", "somebody's");
    expect(await place().push({ known: { id } })).toMatchObject({ error: "not_ours" });
    expect(await place().push({ known: undefined })).toMatchObject({ error: "not_ours" });
    expect(read(there(), "a.txt")).toBe("somebody's");
  });

  it("does not let two new files that differ only in case become one", async () => {
    git("config", "core.ignorecase", "true");
    const p = place();
    await p.push();
    put(local, "name.ts", "mine");
    put(there(), "Name.ts", "other");
    expect(await p.pull()).toMatchObject({ error: "both_changed", text: expect.stringContaining("↔") });
    rmSync(path.join(there(), "Name.ts"));
    put(local, "src", "mine");
    put(there(), "SRC/index.ts", "other");
    expect(await p.pull()).toMatchObject({ error: "both_changed" });
    expect([read(local, "name.ts"), read(local, "src")]).toEqual(["mine", "mine"]);
    // Named anew on one side only: nothing is lost.
    rmSync(path.join(there(), "SRC"), { recursive: true });
    renameSync(path.join(there(), "a.txt"), path.join(there(), "A.txt"));
    expect(await p.pull()).toMatchObject({ ok: true });
    expect(read(local, "A.txt")).toContain("one");
  });

  it("keeps an ignored file whose name has a line break", async () => {
    const p = place();
    put(local, ".gitignore", "*.env\n");
    await p.push();
    put(there(), "a\nb.env", "mine");
    put(local, ".gitignore", "");
    put(local, "a\nb.env", "other");
    expect(await p.push()).toMatchObject({ error: "both_changed" });
    expect(read(there(), "a\nb.env")).toBe("mine");
  });

  it("keeps a folder that was moved in while a removal lay unfinished", async () => {
    const p = place();
    put(local, "sub/b.txt", "b");
    const { id } = await p.push() as { id: string };
    put(dir, "own/doc/draft", "mine");
    utimesSync(path.join(dir, "own/doc/draft"), 1, 1);
    // Cut off after a part of it was removed.
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "xargs"), "#!/bin/sh\nrm -f a.txt\nexit 1\n", { mode: 0o755 });
    writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}' && PATH='${bin}':"$PATH" HOME='${far}' exec sh -c "$last"\n`);
    expect(await place().remove({ id })).toHaveProperty("error");
    const del = `${there()}.${id}.del`;
    expect(existsSync(del)).toBe(true);
    writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}' && HOME='${far}' exec sh -c "$last"\n`);
    mkdirSync(path.join(del, "sub"), { recursive: true });
    renameSync(path.join(dir, "own"), path.join(del, "incoming"));
    expect(await place().remove({ id })).toMatchObject({ error: "left_over" });
    expect(read(del, "incoming/doc/draft")).toBe("mine");
    rmSync(path.join(del, "incoming"), { recursive: true });
    rmSync(path.join(del, "sub"), { recursive: true });
    expect(await place().remove({ id })).toEqual({ ok: true });
    expect(existsSync(del)).toBe(false);
  });

  it("knows a control character in a name from a line break", async () => {
    const p = place();
    put(local, ".gitignore", "*.env\n");
    await p.push();
    put(there(), "a\x01b.env", "mine");
    put(local, ".gitignore", "");
    put(local, "a\x01b.env", "other");
    expect(await p.push()).toMatchObject({ error: "both_changed" });
    expect(read(there(), "a\x01b.env")).toBe("mine");
  });

  it("says whether a copy is there without touching anything, and leaves the put away copy of somebody else alone", async () => {
    const p = place();
    expect(await p.holds("0123456789abcdef")).toBe(false);
    const { id } = await p.push() as { id: string };
    expect([await p.holds(id), await p.holds("0123456789abcdef")]).toEqual([true, false]);
    renameSync(there(), `${there()}.gone`);
    expect(await p.holds(id)).toBe(true);
    expect(await place().pull({ id: "0123456789abcdef", maybe: true })).toMatchObject({ ok: true, tree: "" });
    expect(await place().pull({ id: "0123456789abcdef" })).toMatchObject({ error: "lost" });
    expect([existsSync(there()), existsSync(`${there()}.gone`)]).toEqual([false, true]);
    expect(await place().pull({ id })).toMatchObject({ ok: true, id });
  });

  it("keeps a folder that comes in just as its removal begins", async () => {
    const p = place();
    const { id } = await p.push() as { id: string };
    put(dir, "own/doc/draft", "mine");
    utimesSync(path.join(dir, "own/doc/draft"), 1, 1);
    const bin = path.join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    // Right before the first list of what is there is made.
    writeFileSync(path.join(bin, "find"), `#!/bin/sh\ncase "$*" in *"ls -di"*) [ ! -e '${dir}/own' ] || mv '${dir}/own' ./incoming;; esac\nexec /usr/bin/find "$@"\n`, { mode: 0o755 });
    writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}' && PATH='${bin}':"$PATH" HOME='${far}' exec sh -c "$last"\n`);
    await p.remove({ id });
    const kept = [local, there(), `${there()}.${id}.del`].filter((d) => existsSync(path.join(d, "incoming/doc/draft")));
    expect(kept.length).toBeGreaterThan(0);
  });

  it("writes over nothing when the files that git leaves out cannot be listed", async () => {
    const p = place();
    put(local, ".gitignore", "*.env\n");
    await p.push();
    put(there(), "own.env", "mine");
    put(local, ".gitignore", "");
    put(local, "own.env", "other");
    shim("ls-files -o", "exit 1");
    expect(await p.push()).toEqual({ error: "failed", text: "exit 8" });
    expect(read(there(), "own.env")).toBe("mine");
  });

  /** The other side's tool, failing once when `when` is among its words. */
  const fails = (tool: string, when: string, first = ""): void => {
    const bin = path.join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    const real = execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
    writeFileSync(path.join(bin, tool), `#!/bin/sh\ncase "$*" in *"${when}"*) if [ ! -e '${dir}/failed' ]; then : > '${dir}/failed'; ${first}exit 1; fi;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}' && PATH='${bin}':"$PATH" HOME='${far}' exec sh -c "$last"\n`);
  };

  it("does not take a list that could not be read for an empty one", async () => {
    const p = place();
    const { id } = await p.push() as { id: string };
    const inner = path.join(there(), "inner");
    execFileSync("git", ["init", "-q", inner]);
    put(inner, "x.txt", "mine");
    const own = (...a: string[]) => execFileSync("git", ["-C", inner, "-c", "user.name=a", "-c", "user.email=a@a", ...a]);
    own("add", "-A");
    own("commit", "-qm", "x");
    fails("awk", "inner ");
    expect(await p.remove({ id })).toMatchObject({ error: "failed" });
    expect(await p.remove({ id })).toMatchObject({ error: "submodule" });
    expect(read(inner, "x.txt")).toBe("mine");
  });

  it.each([["find", "-maxdepth 0 -cnewer"], ["sed", "s/^ *//"]])("loses nothing when %s fails once while a folder comes in", async (tool, when) => {
    const p = place();
    const { id } = await p.push() as { id: string };
    put(dir, "own/draft", "mine");
    utimesSync(path.join(dir, "own/draft"), 1, 1);
    fails(tool, when, `mv '${dir}/own' ./incoming; `);
    const first = await p.remove({ id });
    expect(existsSync(path.join(dir, "failed"))).toBe(true);
    expect([local, there(), `${there()}.${id}.del`].some((d) => existsSync(path.join(d, "incoming/draft")))).toBe(true);
    // And it can be ended after all.
    if ("error" in first) expect(await p.remove({ id })).toHaveProperty("ok");
  });
});
