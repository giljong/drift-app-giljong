/**
 * The connections of a host. Each of them says hello first; after that it can ask for what is on the list, and is told
 * of what changes. A connection that is gone changes nothing about the work.
 */
import {
  BASIC_CHANNELS, HOST_CHANNELS, HOST_PROTOCOL, NUMBERED, NUMBERED_ACTS, TASK_CHANNELS, cleanVersion, fitOf, lineOf, lineReader,
  type HostHello, type HostSummary, type ToClient,
} from "../../src/shared/host-protocol";
import { createLeases, type Leases } from "../../src/shared/terminal-lease";
import { randomUUID } from "node:crypto";
import type { TerminalNews } from "../tasks/terminals";
import type { HostCore } from "./core";

/** The other end as a stream: a socket here, two pipes in a test. */
export type Pipe = { write: (text: string) => void; waiting: () => number; end: () => void };
type Client = { id: string; name: string; level: "" | "all" | "basic"; pipe: Pipe; watching: Set<string> };

/** So much may wait for a slow connection. It is ended then, and gets everything afresh when it comes back. */
const MAX_WAITING = 64 * 1024 * 1024;
/** The states in which an AI or a check is at work. */
const AT_WORK = new Set(["running", "delegated", "checking"]);

export type HostExtras = Record<string, (args: unknown, client: { id: string; name: string }) => unknown>;

export function createHostServer(deps: {
  core: Pick<HostCore, "call" | "service" | "terminals">;
  hello: () => Omit<HostHello, "t" | "protocol" | "now" | "ledger" | "features">;
  /** More `host:` channels: files, projects, the phone. */
  extras?: HostExtras;
  shutdown: () => void;
  leases?: Leases;
  protocol?: { major: number; minor: number };
}) {
  const { core } = deps;
  const mine = deps.protocol ?? HOST_PROTOCOL;
  const leases = deps.leases ?? createLeases();
  const clients = new Set<Client>();

  const summary = (): HostSummary => {
    const { tasks } = core.service.client.state();
    return {
      tasks: tasks.filter((t) => !t.parentId).map((t) => ({ id: t.id, title: t.title, status: t.status, at: t.updatedAt })),
      busy: tasks.filter((t) => AT_WORK.has(t.status)).length,
    };
  };
  const say = (c: Client, o: ToClient): void => {
    if (!clients.has(c)) return;
    if (c.pipe.waiting() > MAX_WAITING) return leave(c);
    c.pipe.write(lineOf(o));
  };
  const event = (channel: string, payload: unknown, to: (c: Client) => boolean = () => true): void => {
    for (const c of [...clients]) if (c.level === "all" && to(c)) say(c, { t: "event", channel, payload });
  };
  const tellLease = (card: string): void => event("host:lease", { cardId: card, holder: leases.holder(card) }, (c) => c.watching.has(card));

  function leave(c: Client): void {
    if (!clients.delete(c)) return;
    for (const card of leases.left(c.id)) tellLease(card);
    c.pipe.end();
  }

  const own: HostExtras = {
    "host:summary": summary,
    "host:stop-task": (a) => core.service.client.act("pause", String((a as { id?: unknown })?.id ?? "")),
    "host:shutdown": (a) => {
      const { busy } = summary();
      if (busy && (a as { force?: unknown })?.force !== true) return { error: "busy", busy };
      // The answer goes out first.
      setTimeout(deps.shutdown, 50);
      return { ok: true };
    },
    ...deps.extras,
  };

  function terminal(c: Client, channel: string, a: { cardId?: unknown; after?: unknown; force?: unknown; no?: unknown; data?: unknown; cols?: unknown; rows?: unknown }): unknown {
    const card = String(a?.cardId ?? "");
    const no = Number(a?.no);
    switch (channel) {
      case "host:term-watch": {
        const x = core.terminals.recent(card, Number(a.after) || 0);
        if (!x) return { error: "not_found" };
        c.watching.add(card);
        // Something typed and not sent is still in the line: whoever takes over is told.
        return { ...x, holder: leases.holder(card), unfinished: core.service.halfTyped(card) };
      }
      case "host:term-leave":
        c.watching.delete(card);
        for (const x of [leases.holder(card)]) if (x?.connection === c.id && leases.free(card, x.no)) tellLease(card);
        return { ok: true };
      case "host:term-take": {
        if (!core.terminals.pid(card)) return { error: "not_found" };
        const r = leases.take(card, { connection: c.id, name: c.name }, a.force === true);
        if (!r.ok) return { error: "held", by: r.by.name };
        tellLease(card);
        return { ok: true, no: r.lease.no, unfinished: core.service.halfTyped(card) };
      }
      case "host:term-beat": return leases.beat(card, no) ? { ok: true } : { error: "lease_over" };
      case "host:term-free": if (leases.holder(card)?.connection === c.id && leases.free(card, no)) tellLease(card); return { ok: true };
      case "host:term-type":
        // Typed before somebody else took over, or while the connection was gone: it does not go in.
        if (!leases.types(card, no, c.id)) return { error: "lease_over" };
        return core.terminals.type(card, String(a.data ?? "")) ? { ok: true } : { error: "not_found" };
      default:
        if (leases.holder(card)?.connection !== c.id) return { error: "lease_over" };
        core.terminals.resize(card, Number(a.cols), Number(a.rows));
        return { ok: true };
    }
  }

  async function answer(c: Client, channel: string, args: unknown[]): Promise<unknown> {
    if (c.level === "basic" && !BASIC_CHANNELS.has(channel)) throw new Error("version_differs");
    if (channel.startsWith("host:term-") && HOST_CHANNELS.has(channel)) return terminal(c, channel, (args[0] ?? {}) as object);
    if (HOST_CHANNELS.has(channel)) {
      const fn = own[channel];
      if (!fn) throw new Error("not_here");
      return fn(args[0], c);
    }
    if (!TASK_CHANNELS.has(channel) && !BASIC_CHANNELS.has(channel)) throw new Error("not_allowed");
    const first = args[0] as Record<string, unknown> | undefined;
    if (NUMBERED.has(channel) || (channel === "tasks:act" && NUMBERED_ACTS.has(String(first?.action)))) {
      if (!first || typeof first.requestId !== "string") throw new Error("no_request_id");
      return core.call(channel, { ...first, strict: true }, ...args.slice(1));
    }
    return core.call(channel, ...args);
  }

  function connect(pipe: Pipe): { feed: (piece: string) => void; gone: () => void } {
    const c: Client = { id: randomUUID(), name: "", level: "", pipe, watching: new Set() };
    clients.add(c);
    const refuse = (error: string): void => { say(c, { t: "refused", error }); leave(c); };
    const feed = lineReader((o) => {
      if (!c.level) {
        const theirs = o.t === "hello" ? cleanVersion(o.protocol) : null;
        if (!theirs) return refuse("no_hello");
        c.level = fitOf(mine, theirs).level;
        c.name = String((o.client as { name?: unknown } | undefined)?.name ?? "").replace(/[\x00-\x1f]/g, "").slice(0, 60) || "?";
        const { ledger, now } = core.service.client.requests.view();
        return say(c, { t: "hello", protocol: mine, now, ledger, features: [...TASK_CHANNELS, ...HOST_CHANNELS].filter((x) => !x.startsWith("host:") || x.startsWith("host:term-") || own[x]), ...deps.hello() });
      }
      if (o.t !== "call" || typeof o.id !== "number" || typeof o.channel !== "string") return;
      const id = o.id;
      // JSON has no `undefined`: a missing argument comes as null.
      const args = (Array.isArray(o.args) ? o.args : []).map((x: unknown) => x ?? undefined);
      void answer(c, o.channel, args).then(
        (value) => say(c, { t: "answer", id, value }),
        (err: unknown) => say(c, { t: "answer", id, error: err instanceof Error ? err.message.slice(0, 300) : "failed" }),
      );
    }, refuse);
    return { feed, gone: () => leave(c) };
  }

  return {
    connect,
    summary,
    /** What the task service says to its windows. */
    send: (channel: string, payload: unknown): void => event(channel, payload),
    terminal(n: TerminalNews): void {
      if (n.type === "closed") leases.forget(n.cardId);
      event("host:terminal", n, (c) => c.watching.has(n.cardId));
      if (n.type === "closed") for (const c of clients) c.watching.delete(n.cardId);
    },
    event,
    clients: () => [...clients].filter((c) => c.level).map((c) => ({ id: c.id, name: c.name })),
    stop(): void { for (const c of [...clients]) leave(c); },
  };
}
export type HostServer = ReturnType<typeof createHostServer>;
