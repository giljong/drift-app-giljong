import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SavedSession } from "@drift/core";
import { removeWorktree } from "../electron/claude-projects";
import { commandOf, createSshPlace, dockerArgs, dockerHost, remoteDir, seenFromBox, splitCommand, sshProgram } from "../electron/tasks/place";

const session = { id: "h", name: "Box", host: "box.example", user: "me", port: 22 } as unknown as SavedSession;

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

/** The other computer is another home folder: `ssh` runs its last word there. */
describe.skipIf(process.platform === "win32")("files between two computers", () => {
  let dir = "", local = "", far = "", ssh = "";
  const git = (...a: string[]): string => execFileSync("git", ["-C", local, ...a], { encoding: "utf8" }).trim();
  const put = (root: string, name: string, text: string): void => { mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); writeFileSync(path.join(root, name), text); };
  const read = (root: string, name: string): string => readFileSync(path.join(root, name), "utf8");
  const there = (): string => path.join(far, ".drift/work/t1");
  const place = () => createSshPlace({ session, dir: remoteDir(undefined, "t1"), local, ssh });

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "drift-place-test-")));
    local = path.join(dir, "local");
    far = path.join(dir, "far");
    mkdirSync(local);
    mkdirSync(far);
    ssh = path.join(dir, "ssh");
    writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}' && HOME='${far}' exec sh -c "$last"\n`);
    chmodSync(ssh, 0o755);
    execFileSync("git", ["init", "-q", local]);
    put(local, "a.txt", "one\ntwo\nthree\nfour\nfive\n");
    put(local, ".gitignore", "secret\n");
    git("add", "-A");
    git("commit", "-qm", "first");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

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
    expect(await p.push()).toMatchObject({ ok: true });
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
    const ref = git("for-each-ref", "--format=%(refname)", "refs/drift").split("\n").find((r) => !/-(next|out)$/.test(r))!;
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

  it("brings back what is written between its last look and the change over there", async () => {
    const p = place();
    await p.push();
    // Written the moment the reset (push) or the removal is asked for.
    const late = (when: string, file: string): void => writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}'\ncase "$last" in *"${when}"*) [ -e '${dir}/${file}' ] || { : > '${dir}/${file}'; echo late > '${there()}/${file}'; };; esac\nHOME='${far}' exec sh -c "$last"\n`);
    late("read-tree -m -u", "one.txt");
    expect(await p.push()).toMatchObject({ ok: true });
    expect(read(local, "one.txt")).toBe("late\n");
    expect(read(there(), "one.txt")).toBe("late\n");
    late("rm -rf", "two.txt");
    expect(await p.remove()).toEqual({ ok: true });
    expect(read(local, "two.txt")).toBe("late\n");
    expect(existsSync(there())).toBe(false);
  });

  /** The other side's git, with `body` run when `when` is among its words, once. */
  const shim = (when: string, body: string): void => {
    const bin = path.join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase "$*" in *"${when}"*) if [ ! -e '${dir}/shim' ]; then : > '${dir}/shim'; ${body}; fi;; esac\nexec '${real}' "$@"\n`);
    chmodSync(path.join(bin, "git"), 0o755);
    writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}' && PATH='${bin}':"$PATH" HOME='${far}' exec sh -c "$last"\n`);
  };

  it("takes files that never arrived for nothing the agent did", async () => {
    // The first time nothing of it is written, the second time only a part.
    shim("reset -q --hard", "exit 1");
    const p = place();
    expect(await p.push()).toMatchObject({ error: "failed" });
    expect(await p.pull()).toMatchObject({ ok: true, tree: "" });
    expect(read(local, "a.txt")).toContain("one");
    expect(await p.push()).toMatchObject({ ok: true });
    expect(read(there(), "a.txt")).toContain("one");
    put(local, "a.txt", "newer\n");
    rmSync(path.join(dir, "shim"));
    shim("read-tree -m -u", "rm a.txt; exit 1");
    expect(await p.push()).toMatchObject({ error: "failed" });
    // Also for an app that was started again.
    expect(await place().pull()).toMatchObject({ ok: true, tree: "" });
    expect(read(local, "a.txt")).toBe("newer\n");
    expect(await place().push()).toMatchObject({ ok: true });
    expect(read(there(), "a.txt")).toBe("newer\n");
    rmSync(path.join(dir, "shim"));
    shim("read-tree -m -u", "exit 1");
    put(local, "a.txt", "newest\n");
    await p.push();
    expect(await p.remove()).toEqual({ ok: true });
    expect(existsSync(there())).toBe(false);
    expect(read(local, "a.txt")).toBe("newest\n");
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
    rmSync(path.join(dir, "shim"));
    shim("read-tree -m -u", "echo more > b.txt");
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
    for (const r of git("for-each-ref", "--format=%(refname)", "refs/drift").split("\n")) git("update-ref", "-d", r);
    put(there(), "a.txt", "agent\n");
    far("-c", "user.name=a", "-c", "user.email=a@a", "commit", "-qam", "its own");
    put(there(), "made.txt", "m");
    expect(await place().push()).toMatchObject({ ok: true });
    expect(read(local, "a.txt")).toBe("agent\n");
    expect(read(local, "made.txt")).toBe("m");
    expect(read(there(), "a.txt")).toBe("agent\n");
  });

  it("tells that there is a folder before anything is sent to it", async () => {
    let made = 0;
    writeFileSync(ssh, "#!/bin/sh\nexit 255\n");
    await place().push(() => { made++; });
    expect(made).toBe(0);
    shim("reset -q --hard", "exit 1");
    await place().push(() => { made++; });
    expect(made).toBe(1);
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
