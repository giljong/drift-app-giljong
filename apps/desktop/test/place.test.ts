import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SavedSession } from "@drift/core";
import { removeWorktree } from "../electron/claude-projects";
import { commandOf, createSshPlace, dockerArgs, dockerHost, remoteDir, seenFromBox, splitCommand, sshProgram } from "../electron/tasks/place";
import { again, asOld, dir, far, git, local, place, put, read, session, shim, ssh, there, twoComputers } from "./place-world";

describe("commands", () => {
  it("splits as a shell would, quotes included", () => {
    expect(splitCommand(`"/a b/agent" --x='1 2' acp`)).toEqual(["/a b/agent", "--x=1 2", "acp"]);
    expect(commandOf({ agent: "opencode" })).toEqual(["opencode", "acp"]);
    expect(commandOf({ agent: "acp" })).toEqual([]);
  });
  it("shows a container the task's folders only", () => {
    const p = { image: "img", command: ["opencode", "acp"], name: "n", cwd: "/w", write: ["/r/.git"], read: ["/files"], home: "/h", vars: { A: "1" } };
    const a = dockerArgs({ ...p, platform: "darwin" });
    const mounts = a.filter((x) => x.startsWith("type=bind"));
    expect(mounts).toEqual(['type=bind,"source=/w","target=/w"', 'type=bind,"source=/r/.git","target=/r/.git"', 'type=bind,"source=/files","target=/files",readonly', 'type=bind,"source=/h","target=/drift-home"']);
    expect(a.slice(-3)).toEqual(["img", "opencode", "acp"]);
    expect(a).not.toContain("--network");
    expect(dockerArgs({ ...p, readOnly: true, platform: "linux" })).toEqual(expect.arrayContaining(["--network", "host", 'type=bind,"source=/w","target=/w",readonly']));
    expect(seenFromBox("http://t1.localhost:5/x", "darwin")).toBe("http://host.docker.internal:5/x");
    expect(seenFromBox("http://t1.localhost:5/x", "linux")).toBe("http://t1.localhost:5/x");
    expect(dockerHost("darwin")).toBe("host.docker.internal");
  });
  it("asks nothing over SSH, and quotes what goes to the other shell", () => {
    const r = sshProgram(session, { cwd: "a dir", command: ["x", "it's"], vars: { K: "v w" }, port: 5, remotePort: 6 }, {});
    expect(r.args).toEqual(expect.arrayContaining(["BatchMode=yes", "ExitOnForwardFailure=yes", "127.0.0.1:6:127.0.0.1:5"]));
    expect(r.args.at(-1)).toContain("cd 'a dir' && exec");
    expect(remoteDir("~/work", "drift/t1-ab")).toBe("work/drift-t1-ab");
    expect(remoteDir(undefined, "x")).toBe(".drift/work/x");
  });
});

describe.skipIf(process.platform === "win32")("files between two computers", { timeout: 30_000 }, () => {
  twoComputers();

  it("carries uncommitted work over and the result back, without a commit or a touched index", async () => {
    put(local, "a.txt", "ONE\ntwo\nthree\nfour\nfive\n");
    put(local, "new.txt", "n");
    put(local, "secret", "key");
    const head = git("rev-parse", "HEAD");
    const p = place();
    expect(await p.push()).toMatchObject({ ok: true, cwd: there() });
    expect(read(there(), "a.txt")).toContain("ONE");
    expect(read(there(), "new.txt")).toBe("n");
    expect(existsSync(path.join(there(), "secret"))).toBe(false);
    put(there(), "a.txt", "ONE\ntwo\nthree\nfour\nFIVE\n");
    put(there(), "sub/made.txt", "m");
    rmSync(path.join(there(), "new.txt"));
    // Meanwhile somebody works here, in another place of the same file.
    put(local, "b.txt", "mine");
    expect(await p.pull()).toMatchObject({ ok: true });
    expect(read(local, "a.txt")).toBe("ONE\ntwo\nthree\nfour\nFIVE\n");
    expect(read(local, "sub/made.txt")).toBe("m");
    expect(read(local, "b.txt")).toBe("mine");
    expect(read(local, "secret")).toBe("key");
    expect(existsSync(path.join(local, "new.txt"))).toBe(false);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("diff", "--cached", "--name-only")).toBe("");
  });

  it("overwrites nothing when both sides changed the same line", async () => {
    const p = place();
    await p.push();
    put(there(), "a.txt", "theirs\ntwo\nthree\nfour\nfive\n");
    put(local, "a.txt", "mine\ntwo\nthree\nfour\nfive\n");
    expect(await p.pull()).toMatchObject({ error: "both_changed" });
    expect(read(local, "a.txt")).toContain("mine");
    expect(read(there(), "a.txt")).toContain("theirs");
    expect(await p.push()).toMatchObject({ error: "both_changed" });
    expect(read(there(), "a.txt")).toContain("theirs");
  });

  it("neither uses nor removes a folder it did not make", async () => {
    put(there(), "own.txt", "x");
    const p = place();
    expect(await p.push()).toHaveProperty("error");
    await p.remove();
    expect(read(there(), "own.txt")).toBe("x");
  });

  it("removes its own copy, and starts over from what is here when the copy is gone", async () => {
    const p = place();
    await p.push();
    rmSync(there(), { recursive: true });
    // Said once: what the agent did there is lost.
    expect(await p.pull()).toMatchObject({ error: "lost" });
    expect(await p.push()).toMatchObject({ error: "lost" });
    expect(await p.push({ lostOk: true })).toMatchObject({ ok: true });
    expect(read(there(), "a.txt")).toContain("one");
    expect(await p.remove()).toEqual({ ok: true });
    expect(existsSync(there())).toBe(false);
    expect(git("for-each-ref", "refs/drift")).toBe("");
  });

  it("keeps the two copies of one task apart, so that neither turns back what was done since", async () => {
    const a = place();
    await a.push();
    put(local, "a.txt", "newer\ntwo\nthree\nfour\nfive\n");
    const b = createSshPlace({ session, dir: remoteDir("other", "t1"), local, ssh });
    expect(await b.push()).toMatchObject({ ok: true });
    expect(await a.pull()).toMatchObject({ ok: true });
    expect(read(local, "a.txt")).toContain("newer");
  });

  it("finds its way back when it could not write down what it had sent", async () => {
    const p = place();
    await p.push();
    const ref = git("for-each-ref", "--format=%(refname)", "refs/drift").split("\n").find((r) => !/-(next|out|in|turn)$/.test(r))!;
    git("update-ref", "-d", ref);
    const lock = path.join(local, ".git", `${ref}.lock`);
    put(there(), "made.txt", "m");
    writeFileSync(lock, "");
    expect(await p.pull()).toHaveProperty("error");
    expect(await p.push()).toHaveProperty("error");
    expect(read(there(), "made.txt")).toBe("m");
    rmSync(lock);
    expect(await p.push()).toMatchObject({ ok: true });
    expect(read(local, "made.txt")).toBe("m");
    expect(read(there(), "made.txt")).toBe("m");
  });

  it("tells that there is a folder before anything is sent to it", async () => {
    const made: Array<[string, boolean]> = [];
    writeFileSync(ssh, "#!/bin/sh\nexit 255\n");
    await place().push({ made: (id, sure) => { made.push([id, sure]); } });
    expect(made).toEqual([]);
    shim("read-tree -m -u", "exit 1");
    await place().push({ made: (id, sure) => { made.push([id, sure]); } });
    expect(new Set(made.map(([id]) => id)).size).toBe(1);
    expect(made.slice(0, 2).map(([, sure]) => sure)).toEqual([false, true]);
  });

  it("removes a worktree, but neither the main folder nor unsaved work", async () => {
    const wt = path.join(dir, "wt");
    git("worktree", "add", "-q", "-b", "side", wt);
    expect(await removeWorktree(local)).toHaveProperty("error");
    put(wt, "new.txt", "x");
    expect(await removeWorktree(wt)).toHaveProperty("error");
    rmSync(path.join(wt, "new.txt"));
    put(wt, "secret", "ignored by git");
    expect(await removeWorktree(wt)).toEqual({ ok: true });
    expect(existsSync(wt)).toBe(false);
    expect(git("branch", "--list", "side")).toContain("side");
  });

  it("says when the other computer does not answer", async () => {
    writeFileSync(ssh, "#!/bin/sh\necho 'Permission denied (publickey).' >&2\nexit 255\n");
    expect(await place().push()).toMatchObject({ error: "unreachable", text: expect.stringContaining("Permission denied") });
  });
});
