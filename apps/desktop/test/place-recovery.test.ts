import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SavedSession } from "@drift/core";
import { createSshPlace, remoteDir } from "../electron/tasks/place";
import { again, asOld, dir, far, git, local, place, put, read, session, shim, ssh, there, twoComputers } from "./place-world";

describe.skipIf(process.platform === "win32")("a copy that was cut off, old or not the one that is meant", { timeout: 30_000 }, () => {
  twoComputers();

  it("brings back what is written between its last look and the change over there", async () => {
    const p = place();
    await p.push();
    // Written the moment the reset (push) or the removal is asked for.
    const late = (when: string, file: string): void => writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}'\ncase "$last" in *"${when}"*) [ -e '${dir}/${file}' ] || { : > '${dir}/${file}'; echo late > '${there()}/${file}'; };; esac\nHOME='${far}' exec sh -c "$last"\n`);
    put(local, "a.txt", "sent\n");
    late("read-tree -m -u", "one.txt");
    expect(await p.push()).toMatchObject({ ok: true });
    expect(read(local, "one.txt")).toBe("late\n");
    expect(read(there(), "one.txt")).toBe("late\n");
    late("rm -rf", "two.txt");
    expect(await p.remove()).toEqual({ ok: true });
    expect(read(local, "two.txt")).toBe("late\n");
    expect(existsSync(there())).toBe(false);
  });

  it("takes files that never arrived for nothing the agent did", async () => {
    // The first time nothing of it is written, the second time only a part.
    shim("read-tree -m -u", "exit 1");
    const p = place();
    expect(await p.push()).toMatchObject({ ok: true });
    expect(read(there(), "a.txt")).toContain("one");
    put(local, "a.txt", "newer\n");
    put(local, "b.txt", "b\n");
    // Cut off in the middle; what is written there afterwards is somebody's work.
    again("update-ref refs/drift/done", "exit 1");
    expect(await p.push()).toMatchObject({ error: "failed" });
    put(there(), "result.txt", "agent\n");
    rmSync(path.join(there(), "b.txt"));
    // Also for an app that was started again.
    expect(await place().pull()).toMatchObject({ ok: true });
    expect(read(local, "a.txt")).toBe("newer\n");
    expect(read(local, "b.txt")).toBe("b\n");
    expect(read(local, "result.txt")).toBe("agent\n");
    expect(await place().push()).toMatchObject({ ok: true });
    for (const [f, t] of [["a.txt", "newer\n"], ["b.txt", "b\n"], ["result.txt", "agent\n"]] as const) expect(read(there(), f)).toBe(t);
    // Nothing there is taken away before it came home.
    put(local, "a.txt", "newest\n");
    again("update-ref refs/drift/done", "exit 1");
    await p.push();
    put(there(), "result.txt", "agent 2\n");
    expect(await p.remove()).toEqual({ ok: true });
    expect(existsSync(there())).toBe(false);
    expect(read(local, "a.txt")).toBe("newest\n");
    expect(read(local, "result.txt")).toBe("agent 2\n");
  });

  it("loses nothing that is written in the very moment the files are changed", async () => {
    const p = place();
    await p.push();
    put(local, "a.txt", "here\n");
    shim("read-tree -m -u", "echo there > a.txt");
    // Changed on both sides now: nobody's words are thrown away.
    expect(await p.push()).toMatchObject({ error: "both_changed" });
    expect(read(there(), "a.txt")).toBe("there\n");
    expect(read(local, "a.txt")).toBe("here\n");
    put(local, "a.txt", "one\ntwo\nthree\nfour\nfive\n");
    expect(await p.pull()).toMatchObject({ ok: true });
    put(local, "c.txt", "c");
    again("read-tree -m -u", "echo more > b.txt");
    expect(await p.push()).toMatchObject({ ok: true });
    expect(read(there(), "b.txt")).toBe("more\n");
    expect(await p.pull()).toMatchObject({ ok: true });
    expect(read(local, "b.txt")).toBe("more\n");
    expect(read(local, "a.txt")).toBe("there\n");
  });

  it("knows what already came back, also when its own notes are gone", async () => {
    const p = place();
    await p.push();
    put(there(), "made.txt", "one\n");
    await p.pull();
    for (const r of git("for-each-ref", "--format=%(refname)", "refs/drift").split("\n")) git("update-ref", "-d", r);
    put(there(), "made.txt", "one\ntwo\n");
    expect(await place().pull()).toMatchObject({ ok: true });
    expect(read(local, "made.txt")).toBe("one\ntwo\n");
    // And not over there either: the note here stands on what was given.
    execFileSync("git", ["-C", there(), "update-ref", "refs/drift/done", "refs/drift/in"]);
    put(there(), "made.txt", "one\ntwo\nthree\n");
    expect(await place().push()).toHaveProperty("error");
    expect(read(local, "made.txt")).toBe("one\ntwo\n");
    expect(read(there(), "made.txt")).toBe("one\ntwo\nthree\n");
  });

  it("goes on with a copy that an earlier version made", async () => {
    const p = place();
    await p.push();
    const far = (...a: string[]): string => execFileSync("git", ["-C", there(), ...a], { encoding: "utf8" }).trim();
    far("update-ref", "-d", "refs/drift/done");
    writeFileSync(path.join(there(), ".git/drift-work"), "");
    for (const r of git("for-each-ref", "--format=%(refname)", "refs/drift").split("\n")) git("update-ref", "-d", r);
    put(there(), "a.txt", "agent\n");
    far("-c", "user.name=a", "-c", "user.email=a@a", "commit", "-qam", "its own");
    put(there(), "made.txt", "m");
    expect(await place().push()).toMatchObject({ ok: true });
    expect(read(local, "a.txt")).toBe("agent\n");
    expect(read(local, "made.txt")).toBe("m");
    expect(read(there(), "a.txt")).toBe("agent\n");
  });

  it("does not bring back once more what an earlier version had brought, and the user turned back", async () => {
    await place().push();
    put(there(), "a.txt", "agent\n");
    await place().pull();
    const note = git("rev-parse", git("for-each-ref", "--format=%(refname)", "refs/drift").split("\n").find((r) => !/-out$/.test(r))!);
    asOld(note);
    put(local, "a.txt", "turned back\n");
    expect(await place().pull()).toMatchObject({ ok: true });
    expect(read(local, "a.txt")).toBe("turned back\n");
  });

  it("finds the state of an old copy on whatever branch it is, and stops when it cannot be known", async () => {
    await place().push();
    asOld("");
    const far = (...a: string[]): string => execFileSync("git", ["-C", there(), ...a], { encoding: "utf8" }).trim();
    far("branch", "-m", "feature");
    put(there(), "made.txt", "m");
    expect(await place().pull()).toMatchObject({ ok: true });
    expect(read(local, "made.txt")).toBe("m");
    asOld("");
    far("-c", "user.name=a", "-c", "user.email=a@a", "commit", "-q", "--amend", "--allow-empty", "-m", "own");
    put(there(), "more.txt", "m");
    for (const r of [await place().pull(), await place().push(), await place().remove()]) expect(r).toMatchObject({ error: "unknown_state" });
    expect(existsSync(path.join(there(), "more.txt"))).toBe(true);
  });

  it("does nothing to a folder that is not the copy it made", async () => {
    const p = place();
    const made = await p.push();
    const id = (made as { id: string }).id;
    const other = createSshPlace({ session, dir: remoteDir(undefined, "t2"), local, ssh });
    await other.push();
    const t2 = path.join(far, ".drift/work/t2");
    renameSync(there(), path.join(far, "moved"));
    for (const make of [() => symlinkSync(t2, there()), () => { rmSync(there()); cpSync(t2, there(), { recursive: true }); }]) {
      make();
      put(local, "a.txt", "sent\n");
      for (const r of [await place().pull({ id }), await place().push({ known: { id } }), await place().remove({ id })]) expect(r).toMatchObject({ error: "not_ours" });
      expect(read(t2, "a.txt")).toContain("one");
    }
    rmSync(there(), { recursive: true });
    expect(await place().remove({ id })).toMatchObject({ error: "lost" });
    // Its mark is gone: nobody can say what it is.
    renameSync(path.join(far, "moved"), there());
    rmSync(path.join(there(), ".git/drift-work"));
    for (const r of [await p.pull({ id }), await p.remove({ id })]) expect(r).toMatchObject({ error: "not_ours" });
  });
});
