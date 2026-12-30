/**
 * drift-host: the work of Drift on a computer without a window.
 *
 *   serve     stays in the foreground (systemd starts it like this)
 *   start     starts it apart from this terminal
 *   connect   joins standard input and output to the running host; starts it when there is none
 *   status, stop [--force], check, version, service install | remove
 *
 * It opens no port. Its socket and its files belong to one user.
 */
import { spawn } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { HOST_PROTOCOL, lineOf, lineReader, type HostHello } from "../../src/shared/host-protocol";
import { aiTools } from "../support/health";
import { localShellEnv } from "@drift/host-local";
import { createHostCore } from "./core";
import { lockFolder, openRun } from "./folder";
import { createHostServer, type HostServer } from "./server";
import { checkSystem, isRoot, staysOn, systemctl, UNIT, unitFile, unitText } from "./system";
import { hostFiles } from "./files";
import { hostPhone, type HostPhone } from "./phone";
import { hostProjects } from "./projects";

const VERSION = process.env.DRIFT_HOST_VERSION ?? "0.0.0";
/** Kept apart so that a supervisor does not try again. */
const IN_USE = 3;
const NOT_LIKE_THIS = 4;

const args = process.argv.slice(2);
const command = args[0] ?? "help";
const option = (name: string): string | undefined => { const at = args.indexOf(`--${name}`); return at > 0 ? args[at + 1] : undefined; };
const home = path.join(os.homedir(), ".drift-host");
const dataDir = path.resolve(option("data") ?? process.env.DRIFT_HOST_DATA ?? path.join(home, "data"));
const socketPath = path.join(dataDir, "host.sock");
const fail = (code: number, why: string): never => { process.stderr.write(`drift-host: ${why}\n`); process.exit(code); };

async function serve(): Promise<void> {
  if (isRoot()) fail(NOT_LIKE_THIS, "not as root. Use an account of its own.");
  // One byte is needed for the end of the name.
  if (Buffer.byteLength(socketPath) > (process.platform === "linux" ? 107 : 103)) fail(NOT_LIKE_THIS, `the path of the data folder is too long: ${dataDir}`);
  // Of the connection it was started over: neither its keys nor its terminal are for the work here.
  for (const k of Object.keys(process.env)) if (k.startsWith("SSH_")) delete process.env[k];
  const lock = await lockFolder(dataDir);
  if (!lock) return fail(IN_USE, "another host uses this data folder.");
  const run = openRun(dataDir);
  let stays = await staysOn(Boolean(process.env.DRIFT_HOST_UNIT));

  let server: HostServer | null = null;
  let phone: HostPhone | null = null;
  const locale = (): "ko" | "en" => (/^ko/i.test(process.env.LC_ALL || process.env.LANG || "ko") ? "ko" : "en");
  const name = os.hostname().slice(0, 60);
  const workFolder = path.join(os.homedir(), "drift");
  const core = createHostCore({
    dataDir,
    workFolder,
    locale,
    send: (channel, payload) => { server?.send(channel, payload); phone?.news(channel); },
    terminal: (n) => server?.terminal(n),
    notify: (task, kind) => { server?.event("host:notice", { taskId: task.id, title: task.title, kind }); phone?.notice(task, kind); },
  });
  phone = hostPhone({ dataDir, core, name, app: VERSION, locale, changed: (view) => server?.event("host:mobile-changed", view) });
  const files = hostFiles({ dataDir, core });
  let over = false;
  /** `crash`: the next start says so. */
  const stop = (code = 0, crash = false): void => {
    if (over) return;
    over = true;
    files.dispose();
    phone?.dispose();
    core.dispose();
    if (!crash) run.stop();
    lock.release();
    // Last: who asked for the stop waits for the end of the connection.
    server?.stop();
    listener.close();
    setTimeout(() => process.exit(code), 100);
  };
  server = createHostServer({
    core,
    hello: () => ({ app: VERSION, host: { id: run.id, name, run: run.run }, stays, ...(run.before ? { before: run.before } : {}) }),
    extras: {
      ...files.channels,
      ...phone.channels,
      ...hostProjects({ dataDir, workFolder, core, transfers: files.transfers }),
      "host:check": async () => ({ ...(await checkSystem(dataDir)), tools: await aiTools(core.findTool, localShellEnv), stays: (stays = await staysOn(Boolean(process.env.DRIFT_HOST_UNIT))) }),
    },
    shutdown: () => stop(),
  });

  // A clock that jumped while nothing ran: the computer slept.
  let tick = Date.now();
  setInterval(() => {
    const gone = Date.now() - tick - 15_000;
    tick = Date.now();
    if (gone > 45_000) server?.event("host:slept", { ms: gone, until: tick });
  }, 15_000).unref();

  const listener = net.createServer((s) => {
    s.setEncoding("utf8");
    const c = server!.connect({ write: (t) => void s.write(t), waiting: () => s.writableLength, end: () => s.end() });
    s.on("data", (d) => c.feed(String(d)));
    s.on("error", () => undefined);
    s.on("close", c.gone);
  });
  await core.ready();
  // Left by a run that was killed. Nobody listens on it: the lock is ours.
  rmSync(socketPath, { force: true });
  await new Promise<void>((resolve, reject) => { listener.once("error", reject); listener.listen(socketPath, resolve); });
  chmodSync(socketPath, 0o600);
  void phone.start();
  // One forgotten error must not end the work of every AI here. After an exception nothing can be trusted: what is known is written down, and the system starts it again.
  process.on("unhandledRejection", (err) => console.error("[host] unhandled", err));
  process.on("uncaughtException", (err) => {
    console.error("[host] crashed", err);
    try { stop(1, true); } catch { process.exit(1); }
  });
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(s, () => stop());
  console.log(`drift-host ${VERSION} ${run.run}${run.before ? ` after ${run.before.ended}` : ""}`);
}

const dial = (): Promise<net.Socket | null> =>
  new Promise((resolve) => {
    const s = net.connect(socketPath);
    s.once("connect", () => { s.removeAllListeners("error"); resolve(s); });
    s.once("error", () => resolve(null));
  });

async function start(): Promise<net.Socket> {
  const on = await dial();
  if (on) return on;
  if (isRoot()) fail(NOT_LIKE_THIS, "not as root. Use an account of its own.");
  mkdirSync(path.join(dataDir, "logs"), { recursive: true, mode: 0o700 });
  // With a service of its own the system looks after it.
  if (!(existsSync(unitFile()) && (await systemctl("start", UNIT)) !== null)) {
    const log = path.join(dataDir, "logs", "host.log");
    if (existsSync(log) && statSync(log).size > 5 * 1024 * 1024) renameSync(log, `${log}.old`);
    const out = openSync(log, "a", 0o600);
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", process.argv[1]!, "serve", "--data", dataDir], { detached: true, stdio: ["ignore", out, out], cwd: os.homedir() });
    child.unref();
    closeSync(out);
  }
  for (let i = 0; i < 150; i++) {
    const s = await dial();
    if (s) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  return fail(1, `the host did not start. See ${path.join(dataDir, "logs", "host.log")}`);
}

/** One question to the running host. */
async function ask(channel: string, arg: unknown): Promise<{ hello: HostHello; value: unknown } | null> {
  const s = await dial();
  if (!s) return null;
  s.setEncoding("utf8");
  return new Promise((resolve) => {
    let hello: HostHello;
    s.on("data", lineReader((o) => {
      if (o.t === "hello") { hello = o as unknown as HostHello; s.write(lineOf({ t: "call", id: 1, channel, args: [arg] })); }
      if (o.t !== "answer") return;
      const r = { hello, value: o.value ?? { error: o.error } };
      if (channel !== "host:shutdown" || (r.value as { error?: string }).error) { s.end(); resolve(r); }
      else s.on("close", () => resolve(r));
    }, () => resolve(null)) as (d: unknown) => void);
    s.on("close", () => setImmediate(() => resolve(null)));
    s.write(lineOf({ t: "hello", protocol: HOST_PROTOCOL, app: VERSION, client: { id: "cli", name: "drift-host" } }));
  });
}

async function main(): Promise<void> {
  if (command === "serve") return serve();
  if (command === "start") { (await start()).end(); console.log("running"); return; }
  if (command === "connect") {
    const s = await start();
    process.stdin.pipe(s);
    s.pipe(process.stdout);
    // The connection is over when either side is. The host goes on.
    s.on("close", () => process.exit(0));
    s.on("error", () => process.exit(1));
    process.stdout.on("error", () => process.exit(0));
    return;
  }
  if (command === "status") {
    const r = await ask("host:summary", {});
    console.log(JSON.stringify(r ? { running: true, app: r.hello.app, protocol: r.hello.protocol, host: r.hello.host, stays: r.hello.stays, ...(r.value as object) } : { running: false }));
    return;
  }
  if (command === "stop") {
    const r = await ask("host:shutdown", { force: args.includes("--force") });
    const v = r?.value as { error?: string; busy?: number } | undefined;
    if (v?.error) fail(1, v.error === "busy" ? `${v.busy} at work. Use --force to stop them.` : v.error);
    console.log(r ? "stopped" : "not running");
    return;
  }
  if (command === "check") { console.log(JSON.stringify(await checkSystem(dataDir))); return; }
  if (command === "version") { console.log(JSON.stringify({ app: VERSION, protocol: HOST_PROTOCOL, node: process.versions.node, arch: process.arch })); return; }
  if (command === "service" && args[1] === "install") {
    mkdirSync(path.dirname(unitFile()), { recursive: true });
    writeFileSync(unitFile(), unitText(process.execPath, path.resolve(process.argv[1]!), dataDir));
    if ((await systemctl("daemon-reload")) === null || (await systemctl("enable", UNIT)) === null) fail(1, "systemd does not answer for this user.");
    console.log("installed");
    return;
  }
  if (command === "service" && args[1] === "remove") {
    await systemctl("disable", "--now", UNIT);
    rmSync(unitFile(), { force: true });
    await systemctl("daemon-reload");
    console.log("removed. Projects, tasks and sign-ins stay where they are.");
    return;
  }
  console.log("drift-host serve | start | connect | status | stop [--force] | check | version | service install | service remove   [--data DIR]");
  if (command !== "help") process.exitCode = 2;
}
void main().catch((err: unknown) => fail(1, err instanceof Error ? (err.stack ?? err.message) : String(err)));
