/**
 * The ways to another computer: ssh, or a Linux of this Windows (wsl.exe). Each gives a program whose standard input and
 * output lead there. For ssh the user confirmed the key of the other side once; only that key is accepted from then on.
 */
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { SavedSession } from "@drift/core";
import { sshBinary } from "@drift/host-ssh";

export type Way = { kind: "ssh"; session: SavedSession; /** The file with the one key that was confirmed. */ knownHosts: string } | { kind: "wsl"; distro: string };
export type SshSetup = { bin?: string; /** Before everything else, so that it wins. */ first?: string[] };
export type Ran = { code: number | null; out: string; err: string };

// A systemd unit alone does not keep a WSL distro alive. Leave one independent
// foreground command there while the host is busy. "status" never starts a host.
// Check twice before leaving to cover a final queued request or a review handoff.
export const WAIT_FOR_WSL_WORK = `
cd "$HOME/.drift-host/current" || exit 1
if command -v flock >/dev/null; then
  exec 9<./drift-host
  flock -n 9 || exit 0
fi
idle=0
while [ "$idle" -lt 2 ]; do
  if ./drift-host status | grep -Eq '"busy":[1-9]'; then
    idle=0
    sleep 10
  else
    idle=$((idle+1))
    [ "$idle" -ge 2 ] || sleep 2
  fi
done
`;

export function keepWslWorking(distro: string): void {
  const child = spawn("wsl.exe", ["-d", distro, "--exec", "sh", "-c", WAIT_FOR_WSL_WORK],
    { detached: true, windowsHide: true, stdio: "ignore" });
  child.on("error", (err) => console.warn("WSL background work unavailable", err));
  child.unref();
}

const slash = (p: string): string => (process.platform === "win32" ? p.replace(/\\/g, "/") : p);
const expand = (p: string): string => (/^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(2)) : p);
/** For the shell at the other end, whichever it is: fish and sh read this the same way. */
export const quoteSh = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** Neither the keys nor the screen of this computer are lent to the other one, and no other connection is shared. */
export function sshArgs(way: Extract<Way, { kind: "ssh" }>, o: { first?: string[]; check?: "yes" | "accept-new"; verbose?: boolean; forward?: string } = {}): string[] {
  const s = way.session;
  const set = (x: string): string[] => ["-o", x];
  return [
    ...(o.first ?? []), "-T", ...(o.verbose ? ["-v"] : []), ...(s.port ? ["-p", String(s.port)] : []), ...(s.identityFile ? ["-i", expand(s.identityFile)] : []), ...(s.proxyJump ? ["-J", s.proxyJump] : []),
    ...set(`StrictHostKeyChecking=${o.check ?? "yes"}`), ...set(`UserKnownHostsFile="${slash(way.knownHosts)}"`), ...set("GlobalKnownHostsFile=none"), ...set("UpdateHostKeys=no"),
    ...set("BatchMode=yes"), ...set("ForwardAgent=no"), ...set("ForwardX11=no"), ...set("PermitLocalCommand=no"), ...set("RemoteCommand=none"), ...set("ControlMaster=no"), ...set("ControlPath=none"),
    ...set("ConnectTimeout=15"), ...set("ServerAliveInterval=15"), ...set("ServerAliveCountMax=3"),
    ...(o.forward ? ["-N", ...set("ExitOnForwardFailure=yes"), "-L", o.forward] : set("ClearAllForwardings=yes")),
    "--", `${s.user}@${s.host}`,
  ];
}

export function createReach(setup: SshSetup = {}) {
  const bin = setup.bin ?? sshBinary();
  const first = setup.first ?? [];

  /** `words` go to the other side as they are, without a shell of ours in between. */
  function open(way: Way, words: string[]): ChildProcessWithoutNullStreams {
    return way.kind === "wsl"
      ? spawn("wsl.exe", ["-d", way.distro, "--exec", ...words], { windowsHide: true })
      : spawn(bin, [...sshArgs(way, { first }), words.map(quoteSh).join(" ")], { windowsHide: true });
  }

  /** Runs a script over there. `file` becomes its input; otherwise the script itself is. */
  function run(way: Way, script: string, o: { file?: string; args?: string[]; ms?: number; sent?: (bytes: number) => void } = {}): Promise<Ran> {
    return new Promise((resolve) => {
      const c = open(way, o.file ? ["sh", "-c", script, "sh", ...(o.args ?? [])] : ["sh", "-s", "--", ...(o.args ?? [])]);
      let out = "", err = "";
      const timer = setTimeout(() => c.kill(), o.ms ?? 60_000);
      c.stdout.setEncoding("utf8").on("data", (d: string) => { if (out.length < 1_000_000) out += d; });
      c.stderr.setEncoding("utf8").on("data", (d: string) => { err = (err + d).slice(-8000); });
      c.on("error", (e) => { err += e.message; });
      c.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
      c.stdin.on("error", () => undefined);
      if (!o.file) return void c.stdin.end(script);
      let sent = 0;
      createReadStream(o.file).on("data", (d) => o.sent?.((sent += d.length))).on("error", () => c.kill()).pipe(c.stdin);
    });
  }

  /** The key the other side shows. Nothing is accepted and nobody signs in: it is asked for with no key known at all. */
  async function fingerprint(session: SavedSession): Promise<{ type: string; sha256: string } | { error: string; detail: string }> {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-key-"));
    try {
      const none = path.join(dir, "none");
      writeFileSync(none, "");
      const r = await ssh(sshArgs({ kind: "ssh", session, knownHosts: none }, { first, verbose: true }), 30_000);
      // The one of a computer in between comes first.
      const m = [...r.err.matchAll(/Server host key: (\S+) (SHA256:\S+)/g)].at(-1);
      return m ? { type: m[1]!, sha256: m[2]! } : { error: "unreachable", detail: r.err.split("\n").filter((l) => !l.startsWith("debug")).join("\n").trim().slice(-300) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  /** Writes the key down that the user has seen, and no other: it is asked for once more and compared. */
  async function trust(session: SavedSession, sha256: string, knownHosts: string): Promise<{ ok: true } | { error: string; detail?: string }> {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-key-"));
    try {
      const file = path.join(dir, "known");
      const r = await ssh(sshArgs({ kind: "ssh", session, knownHosts: file }, { first, check: "accept-new", verbose: true }), 30_000);
      const shown = [...r.err.matchAll(/Server host key: (\S+) (SHA256:\S+)/g)].at(-1)?.[2];
      if (!shown || !existsSync(file)) return { error: "unreachable" };
      if (shown !== sha256) return { error: "host_key_changed" };
      mkdirSync(path.dirname(knownHosts), { recursive: true, mode: 0o700 });
      const next = `${knownHosts}.new`;
      writeFileSync(next, readFileSync(file), { mode: 0o600 });
      renameSync(next, knownHosts);
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  function ssh(args: string[], ms: number): Promise<Ran> {
    return new Promise((resolve) => {
      const c = spawn(bin, [...args, "true"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LC_ALL: "C" } });
      let out = "", err = "";
      const timer = setTimeout(() => c.kill(), ms);
      c.stdout.on("data", (d) => { out += d; });
      c.stderr.on("data", (d) => { err += d; });
      c.on("error", (e) => { err += e.message; });
      c.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    });
  }

  /** A port of the other computer's own, on this one's own. The same number where it is free. */
  async function forward(way: Way, port: number): Promise<{ port: number; close: () => void; over: Promise<void> } | { error: string; detail?: string }> {
    // Windows leads its own localhost into its Linux.
    if (way.kind === "wsl") return { port, close: () => undefined, over: new Promise(() => undefined) };
    const here = await freePort(port);
    const c: ChildProcess = spawn(bin, sshArgs(way, { first, forward: `127.0.0.1:${here}:127.0.0.1:${port}` }), { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    let gone = false;
    c.stderr!.on("data", (d) => { err = (err + d).slice(-1000); });
    c.on("error", (e) => { err += e.message; });
    const over = new Promise<void>((resolve) => c.on("close", () => { gone = true; resolve(); }));
    for (let i = 0; i < 150 && !gone; i++) {
      if (await answers(here)) return { port: here, close: () => c.kill(), over };
      await new Promise((r) => setTimeout(r, 100));
    }
    c.kill();
    return { error: "unreachable", detail: err.trim().slice(-300) };
  }

  /** The Linux systems of this Windows. The one of Docker is not for work. */
  async function distros(): Promise<string[]> {
    if (process.platform !== "win32") return [];
    return new Promise((resolve) => {
      const c = spawn("wsl.exe", ["--list", "--quiet"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 });
      const parts: Buffer[] = [];
      c.stdout.on("data", (d: Buffer) => parts.push(d));
      c.on("error", () => resolve([]));
      c.on("close", () => resolve(distrosIn(Buffer.concat(parts))));
    });
  }
  return { open, run, fingerprint, trust, forward, distros };
}
export type Reach = ReturnType<typeof createReach>;

/** `wsl.exe` writes UTF-16, or UTF-8 when it is told to. */
export function distrosIn(raw: Buffer): string[] {
  const text = raw.includes(0) ? raw.toString("utf16le") : raw.toString("utf8");
  return text.replace(/^\ufeff/, "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^docker-desktop/i.test(l));
}

function freePort(want: number): Promise<number> {
  const on = (p: number): Promise<number> => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(p, "127.0.0.1", () => { const at = (s.address() as net.AddressInfo).port; s.close(() => resolve(at)); });
  });
  return on(want).catch(() => on(0));
}
const answers = (port: number): Promise<boolean> => new Promise((resolve) => {
  const s = net.connect(port, "127.0.0.1");
  s.once("connect", () => { s.destroy(); resolve(true); });
  s.once("error", () => resolve(false));
});
