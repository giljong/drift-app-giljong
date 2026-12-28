import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dir, far, local, place, put, read, ssh, there, twoComputers } from "./place-world";

describe.skipIf(process.platform === "win32")("removing a copy without losing what somebody put there", { timeout: 30_000 }, () => {
  twoComputers();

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
