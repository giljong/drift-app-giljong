/**
 * One host as a connected Drift sees it: a program whose standard input and output reach it (ssh, wsl.exe). Comes back by
 * itself after a loss. What was asked for and not answered is not sent again here: whether it ran is asked first
 * (the outbox and `tasks:requests`).
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { HOST_PROTOCOL, cleanVersion, fitOf, lineOf, lineReader, type HostHello, type Version } from "../../src/shared/host-protocol";

export type LinkError = "unreachable" | "auth" | "host_key" | "host_key_changed" | "not_installed" | "refused" | "in_use" | "broken";
export type LinkState = {
  /** `lost`: it was there, or should be, and is tried again. */
  is: "off" | "connecting" | "on" | "lost";
  hello?: HostHello;
  level?: "all" | "basic";
  update?: "host" | "desktop";
  error?: LinkError;
  /** Last words of the program, for the one who has to repair it. */
  detail?: string;
  /** When something was last heard from it. */
  seenAt?: number;
  tries: number;
};

const WAITS = [1000, 2000, 5000, 10_000, 30_000];
const HELLO_MS = 45_000;
const CALL_MS = 120_000;
/** Trying again changes nothing about these. */
const FINAL: ReadonlySet<LinkError> = new Set(["auth", "host_key", "host_key_changed", "not_installed", "refused"]);

/** What ssh, wsl.exe or the host itself wrote when it ended. */
export function linkErrorOf(code: number | null, text: string): LinkError {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Offending .* key/i.test(text)) return "host_key_changed";
  if (/Host key verification failed|authenticity of host/i.test(text)) return "host_key";
  if (/Permission denied|Too many authentication failures|no supported authentication/i.test(text)) return "auth";
  if (/drift-host: another host uses/i.test(text)) return "in_use";
  if (/drift-host: not as root/i.test(text)) return "refused";
  if (code === 127 || /drift-host.*(not found|No such file)/i.test(text)) return "not_installed";
  return code === 255 || /timed out|refused|unreachable|Could not resolve|No route|closed by remote/i.test(text) ? "unreachable" : "broken";
}

export function createHostLink(deps: {
  open: () => ChildProcessWithoutNullStreams;
  me: { id: string; name: string };
  app: string;
  onState: (s: LinkState) => void;
  onEvent: (channel: string, payload: unknown) => void;
  protocol?: Version;
  waits?: number[];
}) {
  const mine = deps.protocol ?? HOST_PROTOCOL;
  const waits = deps.waits ?? WAITS;
  let state: LinkState = { is: "off", tries: 0 };
  let child: ChildProcessWithoutNullStreams | null = null;
  let again: NodeJS.Timeout | undefined;
  let wanted = false;
  let n = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  const set = (next: Partial<LinkState>): void => { state = { ...state, ...next }; deps.onState(state); };

  function open(): void {
    clearTimeout(again);
    if (!wanted || child) return;
    set({ is: state.is === "off" ? "connecting" : state.is, tries: state.tries + 1 });
    let words = "";
    let spoke = false;
    let early: string | null = "";
    let c: ChildProcessWithoutNullStreams;
    try { c = deps.open(); } catch (err) { return ended(null, String((err as Error).message)); }
    child = c;
    const late = setTimeout(() => c.kill(), HELLO_MS);
    const read = lineReader((o) => {
      if (child !== c) return;
      state.seenAt = Date.now();
      if (o.t === "hello") {
        const theirs = cleanVersion(o.protocol);
        if (spoke || !theirs) return;
        spoke = true;
        clearTimeout(late);
        const fit = fitOf(mine, theirs);
        return set({ is: "on", hello: { ...(o as unknown as HostHello), app: String(o.app ?? "").slice(0, 60) }, level: fit.level, update: fit.update, error: undefined, detail: undefined, tries: 0 });
      }
      if (o.t === "refused") { words += ` ${String(o.error)}`; c.kill(); return; }
      if (!spoke) return;
      if (o.t === "answer") {
        const w = waiting.get(Number(o.id));
        if (!w) return;
        waiting.delete(Number(o.id));
        clearTimeout(w.timer);
        if (typeof o.error === "string") w.reject(new Error(o.error));
        else w.resolve(o.value);
      } else if (o.t === "event" && typeof o.channel === "string") deps.onEvent(o.channel, o.payload);
    }, (why) => { words += ` ${why}`; c.kill(); });
    c.stdout.setEncoding("utf8");
    c.stdout.on("data", (d) => {
      // A login script that prints something first is no reason to give up: the host speaks in lines that begin with a brace.
      if (early !== null) {
        early += String(d);
        const at = early.search(/^\{"t":/m);
        if (at < 0) { words = (words + String(d)).slice(-2000); early = early.slice(-64_000); return; }
        d = early.slice(at);
        early = null;
      }
      read(String(d));
    });
    c.stderr.setEncoding("utf8");
    c.stderr.on("data", (d) => { words = (words + String(d)).slice(-2000); });
    c.stdin.on("error", () => undefined);
    c.on("error", (err) => { words += ` ${err.message}`; });
    c.on("close", (code) => { clearTimeout(late); if (child === c) { child = null; ended(code, words); } });
    c.stdin.write(lineOf({ t: "hello", protocol: mine, app: deps.app, client: deps.me }));
  }

  function ended(code: number | null, words: string): void {
    child = null;
    // Whether these ran is not known here.
    for (const [id, w] of waiting) { waiting.delete(id); clearTimeout(w.timer); w.reject(new Error("answer_lost")); }
    if (!wanted) return set({ is: "off", tries: 0 });
    const was = state.is === "on";
    const error = was && code === 0 ? "unreachable" : linkErrorOf(code, words);
    set({ is: "lost", error, detail: words.trim().slice(-400) || undefined });
    if (FINAL.has(error)) return;
    again = setTimeout(open, waits[Math.min(state.tries, waits.length - 1)]!);
  }

  return {
    state: () => state,
    connect(): void { wanted = true; if (!child) { state.tries = 0; open(); } },
    /** Only this connection. The host and its work go on. */
    close(): void {
      wanted = false;
      clearTimeout(again);
      if (child) child.kill();
      else set({ is: "off", tries: 0 });
    },
    call(channel: string, ...args: unknown[]): Promise<unknown> {
      const c = child;
      if (!c || state.is !== "on") return Promise.reject(new Error("host_offline"));
      return new Promise((resolve, reject) => {
        const id = ++n;
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error("answer_lost")); }, CALL_MS);
        waiting.set(id, { resolve, reject, timer });
        c.stdin.write(lineOf({ t: "call", id, channel, args }));
      });
    },
  };
}
export type HostLink = ReturnType<typeof createHostLink>;
