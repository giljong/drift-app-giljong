import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedSession } from "@drift/core";
import { compareVersions, readProbe } from "../electron/hosts/install";
import { distrosIn, sshArgs, WAIT_FOR_WSL_WORK } from "../electron/hosts/reach";
import { createHostsService, type HostsService } from "../electron/hosts/service";
import type { TasksState } from "../electron/tasks/service";
import { hostWorld, type HostWorld } from "./helpers/host-world";

const program = path.resolve(__dirname, "../out/host-ssh-test/drift-host.cjs");
const SSHD = "/usr/sbin/sshd";
const wait = { timeout: 10_000, interval: 60 };
const target = `${process.platform}-${process.arch}`;
const git = (cwd: string, ...a: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

it("버전은 숫자로 비교하고 시험 버전은 정식 버전보다 앞선다", () => {
  const order = ["0.9.0", "0.40.2-beta.2", "0.40.2-beta.13", "0.40.2", "0.41.0"];
  expect([...order].reverse().sort(compareVersions)).toEqual(order);
});

it("점검 결과를 읽어 설치할 수 없는 컴퓨터와 관리자가 할 일을 구분한다", () => {
  const out = (more: Record<string, string>): string => `Welcome!\n${Object.entries({ system: "Linux", arch: "x86_64", uid: "1000", home: "/home/kim", user: "kim", free: "9000000", tar: "1", git: "1", libc: "glibc 2.39", pm: "apt-get", done: "1", ...more }).map(([k, v]) => `${k}=${v}`).join("\n")}`;
  expect(readProbe(out({ systemd: "1", linger: "no", git: "" }))).toMatchObject({ arch: "x64", todo: [{ what: "git", command: "sudo apt-get install -y git" }, { what: "linger", command: "sudo loginctl enable-linger kim" }] });
  expect(readProbe(out({}))).not.toHaveProperty("no");
  for (const [more, no] of [[{ uid: "0" }, "root"], [{ arch: "armv7l" }, "system"], [{ libc: "" }, "libc"], [{ libc: "glibc 2.17" }, "libc"], [{ free: "1000" }, "space"], [{ tar: "" }, "tar"]] as const) expect(readProbe(out(more))).toMatchObject({ no });
  // Cut off in the middle.
  expect(readProbe("system=Linux\nhome=/home/kim")).toBeNull();
});

it.skipIf(process.platform !== "linux")("WSL은 업무와 검수 사이에 대기하고 연속으로 할 일이 없을 때 종료한다", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "drift-wait-"));
  const dir = path.join(home, ".drift-host/current");
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(path.join(dir, "drift-host"), `#!/bin/sh
[ "$1" = status ] || exit 1
echo status >> calls
case $(wc -l < calls) in
  1|3) echo '{"busy":1}' ;;
  *) echo '{"busy":0}' ;;
esac
`, { mode: 0o700 });
    execFileSync("sh", ["-c", "sleep() { :; }\n" + WAIT_FOR_WSL_WORK], { env: { ...process.env, HOME: home }, timeout: 3000 });
    expect(readFileSync(path.join(dir, "calls"), "utf8")).toBe("status\n".repeat(5));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it("WSL 목록은 UTF-16으로 읽고 Docker의 배포판은 빼며, SSH에는 이 컴퓨터의 키와 화면을 빌려주지 않는다", () => {
  expect(distrosIn(Buffer.from("\ufeffUbuntu-24.04\r\ndocker-desktop\r\nDrift-Test\r\n", "utf16le"))).toEqual(["Ubuntu-24.04", "Drift-Test"]);
  const args = sshArgs({ kind: "ssh", session: { user: "kim", host: "-oProxyCommand=x" } as SavedSession, knownHosts: "/k" });
  for (const o of ["ForwardAgent=no", "ForwardX11=no", "StrictHostKeyChecking=yes", "ControlPath=none"]) expect(args).toContain(o);
  // A name that looks like an option is still a name.
  expect(args.slice(-2)).toEqual(["--", "kim@-oProxyCommand=x"]);
});

/** A real ssh server for one's own account, on this computer only, with keys made for the test. It leads into a home of its own. */
describe.skipIf(process.platform === "win32" || !existsSync(SSHD))("SSH로 연결한 실행 환경", () => {
  let w: HostWorld, dir: string, port: number, server: ChildProcess, hosts: HostsService, session: SavedSession;
  let events: Array<{ channel: string; payload: unknown }>;
  const keygen = (file: string): void => void execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  const print = (file: string): string => execFileSync("ssh-keygen", ["-lf", `${file}.pub`], { encoding: "utf8" }).split(" ")[1]!;

  async function sshd(key: string): Promise<void> {
    const conf = path.join(dir, "sshd_config");
    writeFileSync(conf, [`Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${key}`, `AuthorizedKeysFile ${path.join(dir, "me.pub")}`, "StrictModes no", "UsePAM no", "PidFile none", "PasswordAuthentication no", "KbdInteractiveAuthentication no",
      `SetEnv ${Object.entries(w.env).map(([k, v]) => `"${k}=${v}"`).join(" ")}`, ""].join("\n"));
    server = spawn(SSHD, ["-D", "-e", "-f", conf], { stdio: "ignore" });
    await vi.waitFor(() => new Promise<void>((ok, no) => { const s = net.connect(port, "127.0.0.1", () => { s.destroy(); ok(); }); s.on("error", no); }), wait);
  }
  /** As the real package, but with the Node of this computer. */
  function pack(version: string): string {
    const name = `drift-host-${version}-${target}`;
    const at = path.join(dir, "pack", name);
    mkdirSync(at, { recursive: true });
    writeFileSync(path.join(at, "drift-host"), `#!/bin/sh\n[ "$1" = version ] && { echo '{"app":"${version}"}'; exit; }\nexec '${process.execPath}' --disable-warning=ExperimentalWarning '${program}' "$@"\n`);
    chmodSync(path.join(at, "drift-host"), 0o755);
    execFileSync("tar", ["-czf", `${at}.tar.gz`, "-C", path.join(dir, "pack"), name]);
    return `${at}.tar.gz`;
  }
  const make = (): HostsService => createHostsService({
    dir: () => path.join(dir, "hosts"), sessions: () => [session], me: { id: "me", name: "노트북" }, app: "0.0.1", packages: () => [path.join(dir, "pack")],
    send: (channel, payload) => events.push({ channel, payload }), pickFiles: async () => [path.join(dir, "note.txt")], pickPackage: async () => null, saveCopy: async () => true, openFile: async () => true, reveal: () => undefined, showWeb: async () => undefined, notice: () => undefined,
    ssh: { first: ["-F", "/dev/null", "-o", "IdentityAgent=none", "-o", "IdentitiesOnly=yes"] }, waits: [100],
  });
  const hostPid = (): number => (JSON.parse(readFileSync(path.join(w.home, ".drift-host/data/host.json"), "utf8")) as { pid: number }).pid;
  const of = (): ReturnType<HostsService["view"]>[number] => hosts.view()[0]!;
  const tasks = async (id: string): Promise<TasksState["tasks"]> => ((await hosts.call(id, "tasks:state", [])) as TasksState).tasks;
  async function create(id: string, goal: string, cwd: string): Promise<{ id: string }> {
    const { requests } = (await hosts.call(id, "tasks:state", [])) as TasksState;
    const r = (await hosts.call(id, "tasks:create", [{ goal, cwd, requestId: `r-${goal.length}`, stamp: { createdAt: Date.now(), sentAt: Date.now(), hostSeen: requests.now, ledger: requests.ledger } }])) as { id: string; error?: string };
    expect(r).not.toHaveProperty("error");
    return r;
  }

  beforeAll(async () => {
    const { buildHost } = (await import(/* @vite-ignore */ path.resolve(__dirname, "../../../scripts/build-host.mjs"))) as { buildHost: (out: string) => Promise<string> };
    await buildHost(program);
    w = hostWorld();
    dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "drift-ssh-")));
    for (const k of ["me", "host", "other"]) keygen(path.join(dir, k));
    writeFileSync(path.join(dir, "note.txt"), "메모");
    port = await new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => ok(p)); }); });
    session = { id: "s1", name: "사무실", host: "127.0.0.1", user: os.userInfo().username, port, identityFile: path.join(dir, "me"), createdAt: "", updatedAt: "" };
    await sshd(path.join(dir, "host"));
    events = [];
    hosts = make();
  }, 30_000);
  beforeEach(() => { events = []; });
  afterAll(async () => {
    const id = hosts?.view()[0]?.id;
    if (id) await hosts.removeProgram(id);
    hosts?.dispose();
    server?.kill();
    w?.remove();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("지문을 확인한 컴퓨터만 등록하고, 설치하면 연결되며 프로그램 말고는 바꾸지 않는다", async () => {
    const real = print(path.join(dir, "host"));
    expect(await hosts.fingerprint("s1")).toEqual({ type: "ssh-ed25519", sha256: real });
    expect(await hosts.add({ kind: "ssh", sessionId: "s1", fingerprint: print(path.join(dir, "other")) })).toEqual({ error: "host_key_changed" });
    expect(hosts.view()).toEqual([]);
    const r = await hosts.add({ kind: "ssh", sessionId: "s1", fingerprint: real, name: "사무실 리눅스" });
    if (!("ok" in r)) throw new Error(r.error);
    expect(await hosts.probe(r.id)).toMatchObject({ installed: null, home: w.home, package: null });
    hosts.connect(r.id);
    await expect.poll(() => of().error, wait).toBe("not_installed");
    expect(await hosts.install(r.id)).toMatchObject({ error: "no_package", detail: `drift-host-0.0.1-${target}.tar.gz` });
    // A package that was cut short does not become the installed one.
    const file = pack("0.0.1");
    const whole = readFileSync(file);
    writeFileSync(file, whole.subarray(0, whole.length / 2));
    expect(await hosts.install(r.id)).toHaveProperty("error");
    expect(existsSync(path.join(w.home, ".drift-host/current"))).toBe(false);
    writeFileSync(file, whole);
    expect(await hosts.install(r.id)).toEqual({ ok: true, version: "0.0.1" });
    await expect.poll(() => of().is, wait).toBe("on");
    expect(of()).toMatchObject({ name: "사무실 리눅스", fingerprint: real, busy: 0 });
    await expect.poll(() => events.some((e) => e.channel === "hosts:event" && (e.payload as { channel: string }).channel === "host:fresh"), wait).toBe(true);
    // Neither a list of what this computer can do nor its settings can be reached from there, and nothing else asked for.
    await expect(hosts.call(r.id, "tasks:connection-save", [{}])).rejects.toThrow("not_here");
    await expect(hosts.call(r.id, "host:project-import", [{}])).rejects.toThrow("not_here");
  }, 40_000);

  it("Git 프로젝트를 보내 업무를 하고, 결과를 이 컴퓨터의 별도 브랜치로 받는다", async () => {
    const { id } = of();
    const local = path.join(dir, "쇼핑몰");
    mkdirSync(local);
    git(local, "init", "-q", "-b", "main");
    writeFileSync(path.join(local, "a.txt"), "one\n");
    writeFileSync(path.join(local, ".gitignore"), ".env\n");
    git(local, "add", "-A"); git(local, "commit", "-qm", "one");
    writeFileSync(path.join(local, "a.txt"), "two\n");
    writeFileSync(path.join(local, ".env"), "SECRET=1");
    expect(await hosts.planSend(local)).toEqual({ kind: "git", branch: "main", changed: 1, ignored: [".env"], secrets: [] });
    const sent = await hosts.sendProject(id, { local, changes: true });
    expect(sent).toEqual({ ok: true, dir: realpathSync(path.join(w.home, "drift/쇼핑몰")) });
    if (!("ok" in sent)) return;
    expect([git(sent.dir, "status", "--porcelain"), existsSync(path.join(sent.dir, ".env"))]).toEqual(["M a.txt", false]);
    const task = await create(id, "결제 고치기", sent.dir);
    await expect.poll(async () => (await tasks(id)).find((t) => t.id === task.id)?.status, wait).toBe("done");
    writeFileSync(path.join(sent.dir, "b.txt"), "made there\n");
    const got = await hosts.receive(id, task.id);
    expect(got).toMatchObject({ ok: true, kind: "git", into: local, branch: "drift/사무실-리눅스/main" });
    expect(git(local, "show", "drift/사무실-리눅스/main:b.txt")).toBe("made there");
    expect([git(local, "status", "--porcelain"), git(local, "symbolic-ref", "--short", "HEAD")]).toEqual(["M a.txt", "main"]);
    // What was attached here arrives there as a file of its own.
    const [f] = (await hosts.call(id, "tasks:pick-files", [])) as Array<{ name: string; path: string }>;
    expect([f!.name, readFileSync(f!.path, "utf8")]).toEqual(["note.txt", "메모"]);
  }, 40_000);

  it("Git이 없는 폴더는 고른 파일만 받고, 받는 중에 끊기면 아무것도 바뀌지 않는다", async () => {
    const { id } = of();
    const local = path.join(dir, "문서");
    mkdirSync(local);
    for (const f of ["plan.md", "both.md"]) writeFileSync(path.join(local, f), "one");
    const sent = await hosts.sendProject(id, { local });
    if (!("ok" in sent)) throw new Error(sent.error);
    const task = await create(id, "문서 정리", sent.dir);
    await expect.poll(async () => (await tasks(id)).find((t) => t.id === task.id)?.status, wait).toBe("done");
    for (const [f, text] of [["plan.md", "host"], ["both.md", "host"], ["big.bin", "x".repeat(3_000_000)]] as const) writeFileSync(path.join(sent.dir, f), text);
    writeFileSync(path.join(local, "both.md"), "mine");
    const cut = hosts.receive(id, task.id);
    await expect.poll(() => existsSync(path.join(dir, "hosts", id, "tmp")), { ...wait, interval: 1 }).toBe(true);
    hosts.disconnect(id);
    expect(await cut).toHaveProperty("error");
    expect([readFileSync(path.join(local, "plan.md"), "utf8"), existsSync(path.join(local, "big.bin"))]).toEqual(["one", false]);

    // Away: what was seen last can be read, nothing can be asked.
    expect((await tasks(id)).map((t) => t.id)).toContain(task.id);
    await expect(hosts.call(id, "tasks:act", [{ action: "pause", id: task.id }])).rejects.toThrow("host_offline");
    hosts.connect(id);
    await expect.poll(() => of().is, wait).toBe("on");
    const got = await hosts.receive(id, task.id);
    if (!("ok" in got) || got.kind !== "folder") throw new Error(JSON.stringify(got));
    expect(got.files).toEqual([{ path: "big.bin", stand: "new" }, { path: "both.md", stand: "both" }, { path: "made.ts", stand: "new" }, { path: "plan.md", stand: "changed" }]);
    expect(hosts.takeFiles(got.staged, ["plan.md", "both.md"])).toMatchObject({ ok: true, written: ["plan.md"], beside: [{ as: "both (사무실 리눅스).md" }] });
    expect([readFileSync(path.join(local, "plan.md"), "utf8"), readFileSync(path.join(local, "both.md"), "utf8"), existsSync(path.join(local, "big.bin"))]).toEqual(["host", "mine", false]);
  }, 40_000);

  it("웹 화면은 열 때만 이 컴퓨터의 자기 주소로 이어지고, 다른 주소로는 이어지지 않는다", async () => {
    const { id } = of();
    const web = http.createServer((_q, a) => a.end("over there")).listen(0, "127.0.0.1");
    await new Promise((ok) => web.once("listening", ok));
    const at = (web.address() as net.AddressInfo).port;
    const r = await hosts.open(id, `http://localhost:${at}/x`);
    if ("error" in r) throw new Error(r.error);
    // The number was taken, by the very server on this computer.
    expect(new URL(r.url).port).not.toBe(String(at));
    expect(await (await fetch(r.url)).text()).toBe("over there");
    for (const url of ["http://192.168.0.1/", "file:///etc/passwd", "x"]) expect(await hosts.open(id, url)).toEqual({ error: "bad_address" });
    hosts.shut(id);
    await expect.poll(() => fetch(r.url).then(() => "open", () => "shut"), wait).toBe("shut");
    web.close();
  }, 30_000);

  it("업무 중이거나 더 새 버전이 있으면 바꾸지 않고, 바꾼 뒤에는 이전 버전으로 되돌릴 수 있다", async () => {
    const { id } = of();
    const task = await create(id, "HOLD 오래 걸리는 일", w.project);
    await expect.poll(() => w.given("HOLD 오래"), wait).toBe(1);
    const next = pack("0.0.2");
    expect(await hosts.install(id, next)).toMatchObject({ error: "busy" });
    await expect.poll(() => of().is, wait).toBe("on");
    expect((await tasks(id)).find((t) => t.id === task.id)?.status).toBe("running");
    w.go();
    await expect.poll(async () => (await tasks(id)).find((t) => t.id === task.id)?.status, wait).toBe("done");
    const versions = async (): Promise<string[]> => { const real = (f: string): string => path.basename(realpathSync(path.join(w.home, ".drift-host", f))); return [real("current"), real("previous")]; };
    expect(await hosts.install(id, next)).toEqual({ ok: true, version: "0.0.2" });
    expect(await versions()).toEqual(["0.0.2", "0.0.1"]);
    await expect.poll(() => of().is, wait).toBe("on");
    // While an AI is at work it stays as it is.
    rmSync(path.join(w.home, "go"));
    const more = await create(id, "HOLD 다른 일", w.project);
    await expect.poll(() => w.given("HOLD 다른"), wait).toBe(1);
    expect(await hosts.back(id)).toMatchObject({ error: "busy" });
    w.go();
    await expect.poll(() => of().is, wait).toBe("on");
    await expect.poll(async () => (await tasks(id)).find((t) => t.id === more.id)?.status, wait).toBe("done");
    const pid = hostPid();
    expect(await hosts.back(id)).toEqual({ ok: true });
    expect(await versions()).toEqual(["0.0.1", "0.0.2"]);
    await expect.poll(() => of().is, wait).toBe("on");
    // It is the program that runs that has to be the earlier one, not only the link to it.
    expect(hostPid()).not.toBe(pid);
    expect((await tasks(id)).map((t) => t.id)).toContain(task.id);
  }, 60_000);

  it("등록한 컴퓨터의 키가 바뀌면 연결하지 않고, 새 지문을 확인한 뒤에만 다시 연결한다", async () => {
    const { id } = of();
    hosts.dispose();
    server.kill();
    await new Promise((ok) => server.once("close", ok));
    await sshd(path.join(dir, "other"));
    // What a broken program over there sent before is not taken for tasks: the list of computers still opens.
    writeFileSync(path.join(dir, "hosts", id, "seen.json"), JSON.stringify({ tasks: [null] }));
    hosts = make();
    hosts.start();
    await expect.poll(() => of().error, wait).toBe("host_key_changed");
    const { tries } = of();
    await new Promise((ok) => setTimeout(ok, 400));
    // Not tried over and over: somebody may be in between.
    expect(of().tries).toBe(tries);
    expect(await hosts.trustAgain(id, print(path.join(dir, "host")))).toEqual({ error: "host_key_changed" });
    expect(await hosts.trustAgain(id, print(path.join(dir, "other")))).toEqual({ ok: true });
    await expect.poll(() => of().is, wait).toBe("on");
  }, 30_000);
});
