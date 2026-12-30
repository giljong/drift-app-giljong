/**
 * Puts drift-host on another computer: into the user's own folder, without an administrator and without opening a port.
 * What an administrator has to do is only said, as a command to copy.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { linkErrorOf, type LinkError } from "./link";
import type { Reach, Way } from "./reach";

export type Probe = {
  system: string; arch: string; root: boolean; home: string; user: string; os: string;
  /** Free space in the home folder. */
  freeBytes: number; git: boolean; systemd: boolean; linger: boolean | null; wsl: boolean;
  /** What is installed there now, and the version before it. */
  installed: string | null; previous: string | null;
  /** Commands for an administrator, ready to copy. */
  todo: Array<{ what: "git" | "linger"; command: string }>;
  /** Why it cannot be installed there. */
  no?: "root" | "system" | "libc" | "space" | "tar";
};
export type InstallError = LinkError | "no_package" | "bad_package" | "busy" | "newer_installed" | "damaged" | "not_possible" | "failed";

const PROBE = `
v() { [ -x "$1/drift-host" ] && "$1/drift-host" version 2>/dev/null; }
echo "system=$(uname -s)"; echo "arch=$(uname -m)"; echo "uid=$(id -u)"; echo "home=$HOME"; echo "user=$(id -un)"
[ -r /etc/os-release ] && ( . /etc/os-release; echo "os=$PRETTY_NAME" )
echo "free=$(df -Pk "$HOME" 2>/dev/null | awk 'NR==2 { print $4 }')"
command -v git >/dev/null 2>&1 && echo "git=1"
command -v tar >/dev/null 2>&1 && echo "tar=1"
for p in apt-get dnf pacman zypper apk; do command -v $p >/dev/null 2>&1 && { echo "pm=$p"; break; }; done
echo "libc=$(getconf GNU_LIBC_VERSION 2>/dev/null)"
[ -d /run/systemd/system ] && { echo "systemd=1"; echo "linger=$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)"; }
grep -qi microsoft /proc/version 2>/dev/null && echo "wsl=1"
echo "installed=$(v "$HOME/.drift-host/current")"; echo "previous=$(v "$HOME/.drift-host/previous")"
echo "done=1"
`;
/** $1 the version, $2 the hash; the package comes in. What was there before stays as `previous`. */
const PUT = `
set -e
umask 077
b="$HOME/.drift-host"
mkdir -p "$b/versions"
t=$(mktemp -d "$b/new.XXXXXX")
trap 'rm -rf "$t"' EXIT
cat > "$t/p.tar.gz"
if command -v sha256sum >/dev/null 2>&1; then s=$(sha256sum "$t/p.tar.gz"); else s=$(shasum -a 256 "$t/p.tar.gz"); fi
[ "$(echo "$s" | cut -d ' ' -f 1)" = "$2" ] || { echo damaged; exit 9; }
mkdir "$t/x"
tar -xzf "$t/p.tar.gz" -C "$t/x"
d=$(ls "$t/x")
[ -x "$t/x/$d/drift-host" ] || { echo bad_package; exit 9; }
"$t/x/$d/drift-host" version >/dev/null || { echo not_possible; exit 9; }
rm -rf "$b/versions/$1"
mv "$t/x/$d" "$b/versions/$1"
old=$(readlink "$b/current" 2>/dev/null || true)
ln -sfn "versions/$1" "$b/current"
if [ -n "$old" ] && [ "$old" != "versions/$1" ]; then ln -sfn "$old" "$b/previous"; fi
keep=$(readlink "$b/previous" 2>/dev/null || true)
for v in "$b"/versions/*; do case "versions/$(basename "$v")" in "versions/$1"|"$keep") ;; *) rm -rf "$v";; esac; done
echo installed
`;
const BACK = `
set -e
b="$HOME/.drift-host"
p=$(readlink "$b/previous")
[ -x "$b/$p/drift-host" ]
ln -sfn "$(readlink "$b/current")" "$b/previous"
ln -sfn "$p" "$b/current"
echo installed
`;
/** Only the program. Projects, tasks and sign-ins stay, and `data` with them. */
const REMOVE = `
b="$HOME/.drift-host"
if [ -x "$b/current/drift-host" ]; then "$b/current/drift-host" stop --force || true; "$b/current/drift-host" service remove || true; fi
rm -rf "$b/versions" "$b/current" "$b/previous"
echo removed
`;
export const CONNECT = ["sh", "-c", 'exec "$HOME/.drift-host/current/drift-host" connect'];
const own = (args: string): string => `exec "$HOME/.drift-host/current/drift-host" ${args}`;

const versionIn = (json: string | undefined): string | null => { try { return String((JSON.parse(json ?? "") as { app?: unknown }).app ?? "") || null; } catch { return null; } };
export function readProbe(out: string): Probe | null {
  // A login script may have said something before.
  const v = Object.fromEntries(out.split("\n").flatMap((l) => { const m = /^([a-z]+)=(.*)$/.exec(l.trim()); return m ? [[m[1]!, m[2]!]] : []; })) as Record<string, string>;
  if (v.done !== "1" || !v.home?.startsWith("/")) return null;
  const arch = ({ x86_64: "x64", amd64: "x64", aarch64: "arm64", arm64: "arm64" } as Record<string, string>)[v.arch ?? ""] ?? v.arch ?? "";
  const system = (v.system ?? "").toLowerCase();
  const libc = /^glibc (\d+)\.(\d+)/.exec(v.libc ?? "");
  const root = v.uid === "0";
  const freeBytes = (Number(v.free) || 0) * 1024;
  const linger = v.systemd ? v.linger === "yes" : null;
  const add: Record<string, string> = { "apt-get": "sudo apt-get install -y git", dnf: "sudo dnf install -y git", pacman: "sudo pacman -S git", zypper: "sudo zypper install git", apk: "sudo apk add git" };
  const no: Probe["no"] = root ? "root" : (system !== "linux" && system !== process.platform) || !["x64", "arm64"].includes(arch) ? "system"
    : system === "linux" && !(libc && (Number(libc[1]) > 2 || Number(libc[2]) >= 28)) ? "libc" : !v.tar ? "tar" : freeBytes && freeBytes < 600 * 1024 * 1024 ? "space" : undefined;
  return {
    system, arch, root, home: v.home, user: v.user ?? "", os: v.os || v.system || "", freeBytes, git: v.git === "1", systemd: v.systemd === "1", linger, wsl: v.wsl === "1",
    installed: versionIn(v.installed), previous: versionIn(v.previous),
    todo: [...(v.git ? [] : [{ what: "git" as const, command: add[v.pm ?? ""] ?? "git" }]), ...(linger === false && !v.wsl && /^[\w.@-]+$/.test(v.user ?? "") ? [{ what: "linger" as const, command: `sudo loginctl enable-linger ${v.user}` }] : [])],
    ...(no ? { no } : {}),
  };
}

const NAME_RE = /^drift-host-(\d+\.\d+\.\d+[\w.-]*?)-(linux|darwin)-(x64|arm64)\.tar\.gz$/;
export function packageAt(file: string): { file: string; version: string; target: string } | null {
  const m = NAME_RE.exec(path.basename(file));
  return m ? { file, version: m[1]!, target: `${m[2]}-${m[3]}` } : null;
}
export function findPackage(folders: string[], target: string, version: string): string | null {
  for (const dir of folders) {
    if (!existsSync(dir)) continue;
    const hit = readdirSync(dir).map((f) => packageAt(path.join(dir, f))).find((p) => p?.target === target && p.version === version);
    if (hit) return hit.file;
  }
  return null;
}
/** Below zero: `a` is older. A test version comes before what it is a test of. */
export function compareVersions(a: string, b: string): number {
  const cut = (v: string): [number[], string[]] => { const [main, ...pre] = v.split("-"); return [main!.split(".").map(Number), pre.join("-").split(".").filter(Boolean)]; };
  const [[am, ap], [bm, bp]] = [cut(a), cut(b)];
  for (let i = 0; i < 3; i++) if ((am[i] ?? 0) !== (bm[i] ?? 0)) return (am[i] ?? 0) - (bm[i] ?? 0);
  if (!ap.length || !bp.length) return bp.length - ap.length;
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    const [x, y] = [ap[i], bp[i]];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const [nx, ny] = [Number(x), Number(y)];
    return Number.isInteger(nx) && Number.isInteger(ny) ? nx - ny : x < y ? -1 : 1;
  }
  return 0;
}

const hashOf = (file: string): Promise<string> => new Promise((resolve, reject) => { const h = createHash("sha256"); createReadStream(file).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex"))); });

export function createInstaller(reach: Reach) {
  const stop = async (way: Way): Promise<{ error: InstallError; detail?: string } | null> => {
    const r = await reach.run(way, own("stop"));
    return r.code === 0 ? null : { error: r.code === 255 ? "unreachable" : /at work/.test(r.err) ? "busy" : "failed", detail: r.err.trim().slice(-400) };
  };
  return {
    async probe(way: Way): Promise<Probe | { error: LinkError; detail: string }> {
      const r = await reach.run(way, PROBE);
      const p = readProbe(r.out);
      if (p) return p;
      const error = linkErrorOf(r.code, r.err);
      return { error: error === "not_installed" ? "broken" : error, detail: (r.err || r.out).trim().slice(-400) };
    },
    /** Not while an AI is at work over there. */
    async install(way: Way, file: string, progress?: (share: number) => void): Promise<{ ok: true; version: string } | { error: InstallError; detail?: string }> {
      const pack = packageAt(file);
      if (!pack || !existsSync(file)) return { error: "bad_package" };
      const there = await this.probe(way);
      if ("error" in there) return there;
      if (there.no) return { error: "not_possible", detail: there.no };
      if (pack.target !== `${there.system}-${there.arch}`) return { error: "bad_package", detail: `${there.system}-${there.arch}` };
      if (there.installed && compareVersions(pack.version, there.installed) < 0) return { error: "newer_installed", detail: there.installed };
      if (there.installed) {
        const stopped = await stop(way);
        if (stopped) return stopped;
      }
      const all = statSync(file).size;
      const r = await reach.run(way, PUT, { file, args: [pack.version, await hashOf(file)], ms: 15 * 60_000, sent: (n) => progress?.(n / all) });
      if (r.code !== 0 || !/^installed$/m.test(r.out)) {
        const said = /^(damaged|bad_package|not_possible)$/m.exec(r.out)?.[1] as InstallError | undefined;
        return { error: said ?? (r.code === 255 ? "unreachable" : "failed"), detail: r.err.trim().slice(-400) };
      }
      // Another computer that is connected may have started the earlier version again in the meantime.
      await stop(way);
      // Where systemd looks after the user's programs it starts this one too. Without it the host starts at the first connection.
      if (there.systemd) await reach.run(way, own("service install"));
      return { ok: true, version: pack.version };
    },
    /** Not while an AI is at work over there. What runs goes on being the version it was started as, so it is stopped first. */
    async back(way: Way): Promise<{ ok: true } | { error: InstallError; detail?: string }> {
      const stopped = await stop(way);
      if (stopped) return stopped;
      const r = await reach.run(way, BACK);
      if (!/^installed$/m.test(r.out)) return { error: r.code === 255 ? "unreachable" : "failed", detail: r.err.trim().slice(-400) };
      await stop(way);
      if ((await this.probe(way) as Probe).systemd) await reach.run(way, own("service install"));
      return { ok: true };
    },
    remove: async (way: Way): Promise<boolean> => /^removed$/m.test((await reach.run(way, REMOVE)).out),
  };
}
export type Installer = ReturnType<typeof createInstaller>;
