import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanOutput, createEnvRunner } from "../electron/tasks/env-runner";
import { envVars, normalizeEnvConfig, taskUrl, type EnvConfig, type TaskEnv } from "../src/shared/task-env";

const posix = process.platform !== "win32";
const NODE = JSON.stringify(process.execPath);
const undo: Array<() => void> = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); });

function tempDir(): string {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), "drift-env-")));
  undo.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** The real waits are seconds long. What they decide is the same with short ones; the signals, ports and processes stay real. */
const WAITS = { term: 300, look: 150, otherPort: 300 };

function setup(start: Record<string, TaskEnv> = {}) {
  const store = new Map(Object.entries(start));
  const history: string[] = [];
  const base = tempDir();
  const clock = { ahead: 0, asked: 0 };
  const runner = createEnvRunner({
    shellEnv: () => ({ ...process.env, CI: "1" }),
    get: (id) => store.get(id),
    set: (id, env) => { store.set(id, env); history.push(`${id}:${env.server?.phase ?? "-"}`); },
    dataDir: (id) => path.join(base, "data", id),
    takenPorts: () => [...store.values()].map((e) => e.port),
    now: () => { clock.asked++; return Date.now() + clock.ahead; },
    waits: WAITS,
  });
  undo.push(() => runner.dispose());
  const cwd = path.join(base, "work");
  const source = path.join(base, "source");
  mkdirSync(cwd);
  mkdirSync(source);
  const script = (name: string, code: string): string => { writeFileSync(path.join(base, name), code); return `${NODE} ${JSON.stringify(path.join(base, name))}`; };
  return { runner, store, history, base, cwd, source, script, clock };
}

async function until(what: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  for (const end = Date.now() + ms; !(await what()); ) {
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** The clock is asked in every round of waiting. Set ahead before the first round, it would move the limit along with it. */
async function rounds(clock: { asked: number }): Promise<void> {
  const { asked } = clock;
  await until(() => clock.asked > asked + 2);
}

const isAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const portOf = (url: string): number => Number(new URL(url).port);
const fetchPort = async (port: number): Promise<string> => (await fetch(`http://127.0.0.1:${port}/`)).text();
const serve = (port: string, body = '"ok"') => `require("http").createServer((q, s) => s.end(${body})).listen(${port}, "127.0.0.1");`;
const ok = (r: { ok: true; url: string } | { error: string }): string => { if ("error" in r) throw new Error(r.error); return r.url; };

describe("settings", () => {
  it("keeps only what may run, and refuses rather than cuts", () => {
    expect(normalizeEnvConfig(null)).toBeUndefined();
    expect(normalizeEnvConfig({ setup: "  ", copy: [], vars: {}, keepServer: false })).toBeUndefined();
    expect(normalizeEnvConfig({ setup: " npm ci ", dev: "x".repeat(5000), cleanup: 3, keepServer: true })).toEqual({ setup: "npm ci", keepServer: true });
    expect(normalizeEnvConfig({ copy: [".env.local", "./a//b/", "/etc/passwd", "C:\\x", "../up", "a/../../b", "", ".", ".git", "a/.GIT/config", 4] })).toEqual({ copy: [".env.local", "a/b"] });
    expect(normalizeEnvConfig({ vars: { OK_1: "a", "1X": "b", "A-B": "c", PATH: "d", Home: "e", DRIFT_TASK_ID: "f", PORT: "1", N: 3 } })).toEqual({ vars: { OK_1: "a" } });
  });

  it("puts in our own variables and nothing else", () => {
    const v = envVars("T7.3", { port: 21001 }, { vars: { API: "http://localhost:$PORT/${DRIFT_TASK_ID}", OTHER: "$PORTAL $HOME ${SECRET}" } }, { data: "/d" });
    expect(v).toEqual({
      API: "http://localhost:21001/T7.3", OTHER: "$PORTAL $HOME ${SECRET}",
      PORT: "21001", DRIFT_TASK_PORT: "21001", DRIFT_TASK_URL: "http://t7-3.localhost:21001/", DRIFT_TASK_DATA: "/d", DRIFT_TASK_ID: "T7.3",
    });
    expect(taskUrl("업무", 1)).toBe("http://task.localhost:1/");
    expect(new URL(taskUrl(`${"a".repeat(62)}..b`, 80)).hostname.split(".")[0]).toBe("a".repeat(62));
  });
});

describe("output", () => {
  it("reads a long line of words that look like secrets in no time", () => {
    const from = performance.now();
    for (const word of ["tokenizer-", "token_count_", "my-secret-", "abc-def_", "--x-token-", "token_type=word,", "tokenizer=", "--token 1개 ", "password:", 'token="', "a,", "token=a,"]) cleanOutput(`${word.repeat(12_000)} x=1`);
    expect(performance.now() - from).toBeLessThan(2000);
  });

  it("hides what looks like a secret and drops colours", () => {
    const raw = [
      "\x1b[32mready\x1b[0m", "10%\r50%\rdone\r", "STRIPE_KEY=sk_1", "token: abc", '{"password":"p w"}', "Authorization: Basic dXNlcjpwYXNz",
      "postgres://me:hunter2@db/x", "Bearer abcdefghijklmnop", "value plain-secret here", "PORT=3000",
    ].join("\n");
    expect(cleanOutput(raw, ["plain-secret"]).split("\n")).toEqual([
      "ready", "done", "STRIPE_KEY=[hidden]", "token: [hidden]", '{"password":[hidden]}', "Authorization: [hidden]",
      "postgres://me:[hidden]@db/x", "Bearer [hidden]", "value [hidden] here", "PORT=3000",
    ]);
  });
});

describe("ports", () => {
  it("keeps a free port, leaves a used one, and gives no port twice", async () => {
    const { runner, store } = setup();
    const [a, b, c] = await Promise.all(["T1", "T2", "T1"].map((id) => runner.ensurePort(id)));
    expect(a).not.toBe(b);
    expect(c).toBe(a);
    expect(store.get("T1")).toEqual({ port: a });
    const other = net.createServer();
    await new Promise<void>((r) => other.listen(a, "127.0.0.1", r));
    undo.push(() => other.close());
    const next = await runner.ensurePort("T1");
    expect([a, b]).not.toContain(next);
  });
});

describe("setup", () => {
  it.skipIf(!posix)("copies nothing into git's own folder, whatever way leads there", async () => {
    const { runner, cwd, source } = setup();
    mkdirSync(path.join(cwd, ".git/hooks"), { recursive: true });
    symlinkSync(".git/hooks", path.join(cwd, "in"));
    mkdirSync(path.join(source, "in"));
    writeFileSync(path.join(source, "in/post-checkout"), "echo no");
    await runner.prepare("T1", { cwd, source, cfg: { copy: ["in/post-checkout"] } });
    expect(existsSync(path.join(cwd, ".git/hooks/post-checkout"))).toBe(false);
  });

  it("copies without following links outside and without overwriting", async () => {
    const { runner, store, base, cwd, source } = setup();
    writeFileSync(path.join(base, "outside.txt"), "outside");
    mkdirSync(path.join(base, "outdir"));
    writeFileSync(path.join(base, "outdir", "x"), "outside");
    mkdirSync(path.join(source, "lib", "deep"), { recursive: true });
    writeFileSync(path.join(source, "lib", "deep", "a.txt"), "a");
    writeFileSync(path.join(source, ".env"), "NEW=1");
    writeFileSync(path.join(source, ".env.local"), "L=1");
    writeFileSync(path.join(cwd, ".env"), "MINE=1");
    const linkDir = (target: string, name: string) => symlinkSync(target, name, posix ? "dir" : "junction");
    // Keep the file-link cases wherever creation is supported. On restricted
    // Windows machines exercise the same copy boundaries with real junctions.
    let junctions = false;
    try { symlinkSync("deep/a.txt", path.join(source, "lib", "in")); }
    catch (error) {
      if (posix || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      junctions = true;
      linkDir(path.join(source, "lib", "deep"), path.join(source, "lib", "in"));
    }
    if (junctions) {
      linkDir(path.join(source, "lib", "deep"), path.join(source, "lib", "abs"));
      linkDir(path.join(base, "outdir"), path.join(source, "lib", "out"));
    } else {
      symlinkSync(path.join(source, "lib", "deep", "a.txt"), path.join(source, "lib", "abs"));
      symlinkSync("../../outside.txt", path.join(source, "lib", "out"));
    }
    linkDir(path.join(base, "outdir"), path.join(source, "linked"));
    // A folder of the work folder that leads outside is not written into.
    mkdirSync(path.join(source, "conf"));
    writeFileSync(path.join(source, "conf", "k"), "k");
    linkDir(path.join(base, "outdir"), path.join(cwd, "conf"));

    // Fine at home, but from the work folder it would lead outside.
    writeFileSync(path.join(base, "outdir", "sample"), "outside");
    writeFileSync(path.join(source, "conf", "sample"), "s");
    if (junctions) linkDir(path.join(source, "conf"), path.join(source, "lib", "viaconf"));
    else symlinkSync("../conf/sample", path.join(source, "lib", "viaconf"));

    // ".." after a link is the parent of what the link leads to: outside here.
    mkdirSync(path.join(base, "outdir", "deep"));
    linkDir(path.join(base, "outdir", "deep"), path.join(source, "lib", "far"));
    if (junctions) linkDir(path.join(source, "lib", "far"), path.join(source, "lib", "viafar"));
    else symlinkSync("far/../x", path.join(source, "lib", "viafar"));

    const copy = [".env", ".env.local", "lib", "linked", "linked/x", "conf", "conf/k", "missing"];
    expect(await runner.prepare("T1", { cwd, source, cfg: { copy } })).toEqual({ ok: true });
    expect(store.get("T1")?.copied).toEqual([".env.local", "lib"]);
    expect(readFileSync(path.join(cwd, ".env"), "utf8")).toBe("MINE=1");
    expect(readFileSync(path.join(cwd, "lib", "deep", "a.txt"), "utf8")).toBe("a");
    if (junctions) {
      for (const name of ["in", "abs"]) {
        expect(lstatSync(path.join(cwd, "lib", name)).isSymbolicLink()).toBe(true);
        expect(realpathSync(path.join(cwd, "lib", name, "a.txt"))).toBe(path.join(cwd, "lib", "deep", "a.txt"));
      }
    } else {
      expect(path.normalize(readlinkSync(path.join(cwd, "lib", "in")))).toBe(path.normalize("deep/a.txt"));
      expect(realpathSync(path.join(cwd, "lib", "abs"))).toBe(path.join(cwd, "lib", "deep", "a.txt"));
    }
    expect(existsSync(path.join(cwd, "lib", "out"))).toBe(false);
    for (const l of ["viaconf", "far", "viafar"]) expect(() => lstatSync(path.join(cwd, "lib", l))).toThrow();
    expect(() => lstatSync(path.join(cwd, "linked"))).toThrow();
    expect(existsSync(path.join(base, "outdir", "k"))).toBe(false);
  });

  it("runs once for two calls, with the task's variables and without CI", async () => {
    const { runner, store, base, cwd, source, script } = setup();
    const cmd = script("s.js", `require("fs").appendFileSync("ran", JSON.stringify([process.env.PORT, process.env.CI ?? null, process.env.MODE, require("fs").existsSync(process.env.DRIFT_TASK_DATA)]) + "\\n")`);
    const p = { cwd, source, cfg: { setup: cmd, vars: { MODE: "m$PORT" } } };
    expect(await Promise.all([runner.prepare("T1", p), runner.prepare("T1", p)])).toEqual([{ ok: true }, { ok: true }]);
    const port = store.get("T1")!.port;
    expect(readFileSync(path.join(cwd, "ran"), "utf8").trim()).toBe(JSON.stringify([String(port), null, `m${port}`, true]));
    expect(store.get("T1")?.setup).toMatchObject({ state: "done", code: 0 });
    expect(existsSync(path.join(base, "data", "T1"))).toBe(true);
  });

  it("reports a failed command with its last output, secrets hidden", async () => {
    const { runner, store, cwd, source, script } = setup();
    const cmd = script("f.js", `console.error("x".repeat(100000)); console.error("API_TOKEN=abc123 " + process.env.DB_PASSWORD); console.error("no lockfile"); process.exitCode = 3;`);
    expect(await runner.prepare("T1", { cwd, source, cfg: { setup: cmd, vars: { DB_PASSWORD: "hunter22" } } })).toEqual({ error: "setup_failed" });
    const s = store.get("T1")!.setup!;
    expect(s).toMatchObject({ state: "failed", code: 3 });
    expect(s.tail!.length).toBeLessThanOrEqual(2000);
    expect(s.tail).toContain("no lockfile");
    expect(runner.log("T1")).toContain("API_TOKEN=[hidden] [hidden]");
    expect(runner.log("T1")).not.toMatch(/abc123|hunter22/);
    expect(runner.log("T1").length).toBeLessThanOrEqual(64 * 1024);
  });

  it("starts nothing any more when it was stopped before the command began", async () => {
    const { runner, store, cwd, source } = setup({ T1: { port: 0 } });
    const p = runner.prepare("T1", { cwd, source, cfg: { setup: "touch made" } });
    await runner.stop("T1");
    expect(await p).toEqual({ error: "stopped" });
    expect(existsSync(path.join(cwd, "made"))).toBe(false);
    expect(store.get("T1")!.setup?.state).not.toBe("done");
  });

  it.skipIf(!posix)("ends a setup command that a crash left running", async () => {
    const a = setup({ T1: { port: 0 } });
    void a.runner.prepare("T1", { cwd: a.cwd, source: a.source, cfg: { setup: "sleep 30" } });
    await until(() => Boolean(a.store.get("T1")!.setup?.startMark));
    const left = structuredClone(a.store.get("T1")!);
    const b = setup({ T1: left });
    await b.runner.recover(["T1"]);
    await until(() => !isAlive(left.setup!.pid!), 2000);
    expect(b.store.get("T1")!.setup).toMatchObject({ state: "failed" });
  });

  it.skipIf(!posix)("ends it also when the crash came before its number was known, but nobody it cannot tell for sure", async () => {
    const start = (env: NodeJS.ProcessEnv) => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", env });
      undo.push(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } });
      return child;
    };
    const other = start(process.env);
    const own = start({ ...process.env, DRIFT_RUN: "run-of-t1" });
    await until(() => isAlive(other.pid!) && isAlive(own.pid!));
    // Began in the very moment, and has the number that was written down: that proves nothing.
    const { runner, store } = setup({ T1: { port: 0, cleaning: { at: Date.now(), pid: other.pid! } }, T2: { port: 0, setup: { state: "running", at: Date.now(), run: "run-of-t1" } } });
    await runner.recover(["T1", "T2"]);
    await until(() => own.exitCode !== null || own.signalCode !== null, 2000);
    expect(isAlive(other.pid!)).toBe(true);
    expect(store.get("T1")!.cleaning).toBeUndefined();
    expect(runner.log("T1")).toContain(String(other.pid));
    expect(store.get("T2")!.setup).toMatchObject({ state: "failed" });
  });

  it("stops a command that takes longer than ten minutes", async () => {
    const { runner, store, cwd, source, script, clock } = setup();
    const done = runner.prepare("T1", { cwd, source, cfg: { setup: script("w.js", "setInterval(() => {}, 1000)") } });
    await until(() => runner.pids("T1").length === 1);
    const [pid] = runner.pids("T1");
    await rounds(clock);
    clock.ahead = 11 * 60_000;
    expect(await done).toEqual({ error: "setup_timeout" });
    expect(store.get("T1")?.setup?.state).toBe("failed");
    expect(isAlive(pid)).toBe(false);
  });
});

describe("server", () => {
  it.skipIf(!posix)("does not go on naming an address where nobody answers any more", async () => {
    const { runner, store, cwd, base, script } = setup();
    const flag = path.join(base, "shut");
    const dev = script("shut.cjs", `const fs = require("fs"); const s = require("http").createServer((q, r) => r.end("ok")); s.listen(process.env.PORT, "127.0.0.1"); setInterval(() => { if (fs.existsSync(${JSON.stringify(flag)})) { s.close(); s.closeAllConnections(); } }, 20);`);
    ok(await runner.startServer("T1", { cwd, cfg: { dev } }));
    expect(store.get("T1")!.server!.phase).toBe("on");
    writeFileSync(flag, "");
    await until(() => store.get("T1")!.server!.phase !== "on", 8000);
    // Asked for again, it is one that answers.
    rmSync(flag);
    const url = ok(await runner.startServer("T1", { cwd, cfg: { dev } }));
    expect(await fetchPort(portOf(url))).toBe("ok");
    await runner.stopServer("T1");
  });

  it("runs two tasks next to each other and starts each only once", async () => {
    const { runner, store, cwd, script } = setup();
    const dev = script("s.js", serve("process.env.PORT", "process.env.DRIFT_TASK_ID"));
    const [a, again, b] = (await Promise.all(["T1", "T1", "T2"].map((id) => runner.startServer(id, { cwd, cfg: { dev } })))).map(ok);
    expect(again).toBe(a);
    expect(a).toBe(taskUrl("T1", store.get("T1")!.port));
    expect(await fetchPort(portOf(a))).toBe("T1");
    expect(await fetchPort(portOf(b))).toBe("T2");
    const pid = store.get("T1")!.server!.pid;
    expect(store.get("T1")?.server).toMatchObject({ phase: "on", url: a });
    if (posix) expect(store.get("T1")?.server?.startMark).toBeTruthy();
    expect(ok(await runner.startServer("T1", { cwd, cfg: { dev } }))).toBe(a);
    expect(store.get("T1")!.server!.pid).toBe(pid);
    // Stop, start and stop crossing each other: the last word counts, on the same port.
    const stop = runner.stopServer("T1");
    const restart = runner.startServer("T1", { cwd, cfg: { dev } });
    await stop;
    expect(ok(await restart)).toBe(a);
    const third = [runner.stopServer("T1"), runner.startServer("T1", { cwd, cfg: { dev } }), runner.stopServer("T1")] as const;
    expect(await third[1]).toEqual({ error: "stopped" });
    await Promise.all(third);
    expect(store.get("T1")?.server?.phase).toBe("stopped");
    expect(runner.pids("T1")).toEqual([]);
    expect(await fetchPort(portOf(b))).toBe("T2");
  });

  it.skipIf(!posix)("finds the address of a server that ignores $PORT", async () => {
    const { runner, store, cwd, script } = setup();
    const url = ok(await runner.startServer("T1", { cwd, cfg: { dev: script("i.js", serve("0")) } }));
    expect(portOf(url)).not.toBe(store.get("T1")!.port);
    expect(await fetchPort(portOf(url))).toBe("ok");
  });

  it.skipIf(!posix).each(["/", ""])("does not take another program's page for the task's own, whatever folder it works in", async (at) => {
    const { runner, store, cwd, script, clock } = setup({ T1: { port: 0 } });
    const port = await runner.ensurePort("T1");
    // Started before the command, and opens the port only when the command is running.
    const other = spawn(process.execPath, ["-e", `process.stdin.once("data", () => { ${serve(String(port))} });`], { cwd: at || cwd, stdio: ["pipe", "ignore", "ignore"] });
    undo.push(() => other.kill("SIGKILL"));
    // Start times are known to the second.
    if (!at) await new Promise((r) => setTimeout(r, 1100));
    const p = runner.startServer("T1", { cwd, cfg: { dev: script("idle.js", "setTimeout(() => {}, 60000);") } });
    await until(() => runner.pids("T1").length > 0);
    other.stdin!.write("open");
    await until(async () => fetchPort(port).then(() => true, () => false));
    // One that began after the port was open has ended.
    await rounds(clock);
    expect(store.get("T1")!.server!.phase).toBe("starting");
    clock.ahead = 120_000;
    expect(await p).toEqual({ error: "port_taken" });
    expect(isAlive(other.pid!)).toBe(true);
  }, 15_000);

  it("can be stopped while it starts", async () => {
    const { runner, store, cwd, script } = setup();
    const start = runner.startServer("T1", { cwd, cfg: { dev: script("n.js", "setInterval(() => {}, 1000)") } });
    await until(() => runner.pids("T1").length > 0);
    const [pid] = runner.pids("T1");
    await runner.stopServer("T1");
    expect(await start).toEqual({ error: "stopped" });
    expect(store.get("T1")?.server).toMatchObject({ phase: "stopped" });
    expect(isAlive(pid)).toBe(false);
  });

  it("gives up on a server that opens nothing within a minute", async () => {
    const { runner, store, cwd, script, clock } = setup();
    const start = runner.startServer("T1", { cwd, cfg: { dev: script("n.js", "setInterval(() => {}, 1000)") } });
    await until(() => runner.pids("T1").length > 0);
    const [pid] = runner.pids("T1");
    await rounds(clock);
    clock.ahead = 61_000;
    expect(await start).toEqual({ error: "port_timeout" });
    expect(store.get("T1")?.server?.phase).toBe("failed");
    expect(isAlive(pid)).toBe(false);
  });

  it.skipIf(!posix)("ends grandchildren too, also those that ignore SIGTERM", async () => {
    const { runner, cwd, script } = setup();
    const leaf = script("leaf.js", `process.on("SIGTERM", () => {}); require("fs").writeFileSync("leaf", String(process.pid)); ${serve("process.env.PORT")}`);
    // It holds no port, so nothing but the forced end of the whole group reaches it.
    const mid = script("mid.js", `process.on("SIGTERM", () => {}); require("fs").writeFileSync("mid", String(process.pid)); require("child_process").spawn(${JSON.stringify(leaf)}, { shell: true, stdio: "inherit" }); setInterval(() => {}, 1000);`);
    ok(await runner.startServer("T1", { cwd, cfg: { dev: `${mid}; true` } }));
    const pids = ["leaf", "mid"].map((f) => Number(readFileSync(path.join(cwd, f), "utf8")));
    undo.push(() => pids.filter(isAlive).forEach((p) => process.kill(p, "SIGKILL")));
    expect(pids.map(isAlive)).toEqual([true, true]);
    await runner.stopServer("T1");
    await until(() => !pids.some(isAlive));
  });

  it.skipIf(!posix)("keeps hold of a server whose shell ended first", async () => {
    const { runner, store, cwd, script } = setup();
    const url = ok(await runner.startServer("T1", { cwd, cfg: { dev: `${script("s.js", serve("process.env.PORT", "String(process.pid)"))} &` } }));
    const pid = Number(await fetchPort(portOf(url)));
    await until(() => store.get("T1")?.server?.pid === pid);
    expect(runner.pids("T1")).toEqual([pid]);
    expect(store.get("T1")?.server?.phase).toBe("on");
    await runner.stopServer("T1");
    await until(() => !isAlive(pid));
  });

  it("notes a server that dies on its own and does not start it again", async () => {
    const { runner, store, history, cwd, script } = setup();
    const dev = script("d.js", `require("http").createServer((q, s) => { s.end("bye", () => { console.error("boom"); process.exit(q.url === "/ok" ? 0 : 7); }); }).listen(process.env.PORT, "127.0.0.1");`);
    const url = ok(await runner.startServer("T1", { cwd, cfg: { dev } }));
    await fetchPort(portOf(url));
    await until(() => store.get("T1")?.server?.phase === "failed");
    expect(store.get("T1")?.server).toMatchObject({ code: 7, tail: "boom" });
    expect(runner.pids("T1")).toEqual([]);
    expect(history.filter((h, i) => h !== history[i - 1])).toEqual(["T1:-", "T1:starting", "T1:on", "T1:failed"]);
    // One that never gets as far, and a command that does not exist.
    expect(await runner.startServer("T1", { cwd, cfg: { dev: "drift-no-such-command" } })).toEqual({ error: "server_exited" });
    expect(await runner.startServer("T1", { cwd: path.join(cwd, "none"), cfg: { dev } })).toEqual({ error: "folder_missing" });
    expect(await runner.startServer("T1", { cwd, cfg: {} })).toEqual({ error: "no_command" });
  });

  it.skipIf(!posix)("does not take another program for its server when that one takes the port at once", async () => {
    const { runner, store, cwd, base, script } = setup();
    const dev = script("gives.cjs", `const s = require("http").createServer((q, r) => { r.end("mine"); if (q.url === "/give") { s.close(); s.closeAllConnections?.(); } }).listen(process.env.PORT, "127.0.0.1"); setInterval(() => {}, 1000);`);
    const port = portOf(ok(await runner.startServer("T1", { cwd, cfg: { dev } })));
    // It tries until the port is free, so that nobody sees a moment without an answer.
    const other = spawn(process.execPath, ["-e", `const s = require("http").createServer((q, r) => r.end("other")); s.on("error", () => setTimeout(() => s.listen(${port}, "127.0.0.1"), 5)); s.listen(${port}, "127.0.0.1");`], { cwd: base, stdio: "ignore" });
    undo.push(() => other.kill("SIGKILL"));
    await fetch(`http://127.0.0.1:${port}/give`, { headers: { connection: "close" } }).then((r) => r.text()).catch(() => "");
    await until(async () => (await fetchPort(port).catch(() => "")) === "other");
    const next = portOf(ok(await runner.startServer("T1", { cwd, cfg: { dev } })));
    expect(next).not.toBe(port);
    expect([await fetchPort(next), await fetchPort(port)]).toEqual(["mine", "other"]);
    expect(store.get("T1")?.server).toMatchObject({ phase: "on" });
  });

  it.skipIf(!posix)("ends at once also a server that left the group", async () => {
    const { runner, cwd, script, store } = setup();
    const dev = script("away.cjs", `const c = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(serve("process.env.PORT", "String(process.pid)"))}], { detached: true, stdio: "ignore" }); setInterval(() => {}, 1000);`);
    const pid = Number(await fetchPort(portOf(ok(await runner.startServer("T1", { cwd, cfg: { dev } })))));
    expect(isAlive(pid)).toBe(true);
    runner.dispose();
    await until(() => !isAlive(pid), 2000);
    expect(store.get("T1")!.server!.run).toBeUndefined();
  });

  it("ends everything at once when the app quits", async () => {
    const { runner, store, cwd, source, script } = setup();
    ok(await runner.startServer("T1", { cwd, cfg: { dev: script("s.js", serve("process.env.PORT")) } }));
    const prep = runner.prepare("T2", { cwd, source, cfg: { setup: script("w.js", "setInterval(() => {}, 1000)") } });
    await until(() => runner.pids("T2").length > 0);
    const pids = [...runner.pids("T1"), ...runner.pids("T2")];
    runner.dispose();
    expect(store.get("T1")?.server?.phase).toBe("stopped");
    expect(store.get("T2")?.setup?.state).toBe("failed");
    expect(await prep).toEqual({ error: "stopped" });
    await until(() => pids.every((p) => !isAlive(p)));
    expect(await runner.startServer("T1", { cwd, cfg: { dev: "true" } })).toEqual({ error: "stopped" });
  });
});

describe.skipIf(!posix)("after a crash", () => {
  function leftover(): ChildProcess {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    undo.push(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } });
    return child;
  }
  const mark = (pid: number): string => execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).trim();

  it("ends the old server only when its start time is the stored one", async () => {
    const [mine, foreign, unmarked] = [leftover(), leftover(), leftover()];
    const server = (pid: number, startMark?: string): TaskEnv => ({ port: 21500, server: { phase: "on", pid, startMark, url: "http://x/" } });
    const { runner, store } = setup({
      T1: { ...server(mine.pid!, mark(mine.pid!)), setup: { state: "running", at: 1 } },
      T2: server(foreign.pid!, "Mon Jan  1 00:00:00 2001"),
      T3: server(unmarked.pid!),
    });
    await runner.recover(["T1", "T2", "T3", "T4"]);
    await until(() => mine.exitCode !== null || mine.signalCode !== null);
    expect(isAlive(foreign.pid!)).toBe(true);
    expect(isAlive(unmarked.pid!)).toBe(true);
    for (const id of ["T1", "T2", "T3"]) expect(store.get(id)?.server).toMatchObject({ phase: "stopped", pid: undefined });
    expect(store.get("T1")?.setup?.state).toBe("failed");
  });
});

describe("clean-up", () => {
  it("stops the server, runs the command, then removes only the task's data", async () => {
    const { runner, store, base, cwd, script } = setup();
    const cfg: EnvConfig = { dev: script("s.js", serve("process.env.PORT")), cleanup: script("c.js", `require("fs").writeFileSync("cleaned", process.env.DRIFT_TASK_DATA)`) };
    ok(await runner.startServer("T1", { cwd, cfg }));
    const data = path.join(base, "data", "T1");
    mkdirSync(path.join(base, "data", "T2"));
    writeFileSync(path.join(data, "db"), "x");
    // A failing command leaves the data for another try.
    expect(await runner.cleanup("T1", { cwd, cfg: { cleanup: "exit 4" } })).toEqual({ error: "cleanup_failed" });
    expect(store.get("T1")?.server?.phase).toBe("stopped");
    expect(existsSync(path.join(data, "db"))).toBe(true);
    expect(await runner.cleanup("T1", { cwd, cfg })).toEqual({ ok: true });
    expect(readFileSync(path.join(cwd, "cleaned"), "utf8")).toBe(data);
    expect(existsSync(data)).toBe(false);
    expect(existsSync(path.join(base, "data", "T2"))).toBe(true);
    expect(existsSync(cwd)).toBe(true);
  });

  it("refuses a data folder that holds the work folder", async () => {
    const base = tempDir();
    const cwd = path.join(base, "work");
    mkdirSync(cwd);
    const runner = createEnvRunner({ shellEnv: () => process.env, get: () => undefined, set: () => undefined, dataDir: () => base, takenPorts: () => [] });
    expect(await runner.cleanup("T1", { cwd, cfg: undefined })).toEqual({ error: "data_dir_refused" });
    expect(existsSync(cwd)).toBe(true);
  });
});
