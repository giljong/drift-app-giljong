/**
 * What the user has sent and Drift has not taken over yet. The screen shows a message the moment it is sent; this is
 * what keeps it from getting lost: it is written down before it goes out, stays until its task has it on disk, and is
 * sent again under the same id, which the service takes only once.
 */
import { FRESH_MS, type RequestStamp } from "../shared/request-ledger.js";

export type UnsentState =
  /** Behind an earlier message of the same lane. */
  | "waiting"
  | "sending"
  /** Taken over, and on disk. Kept until the task shows it itself. */
  | "accepted"
  | "failed";

export type Unsent<P> = {
  id: string;
  /** Messages of one lane go out one after another, in the order they were written; lanes do not wait for each other. */
  lane: string;
  text: string;
  files: string[];
  at: number;
  state: UnsentState;
  error?: string;
  /** The task shows it itself by now. It has it in memory; only the answer to `send` says that it is on disk. */
  seen?: boolean;
  /** It is taking longer than usual until it is safe. */
  late?: boolean;
  /** What was known of the computer with the tasks when it was written. */
  seenHost?: Pick<RequestStamp, "hostSeen" | "ledger">;
  /** When the user said again that they still want it. */
  confirmed?: number;
  /** It may have run, so it can only go out as something new. */
  renew?: boolean;
  payload: P;
};

/** Longer than it takes until the task has been read again with it. */
const KEEP_MS = 5000;
/** The task has it, but only in memory: until it is on disk it is asked again, so that it survives whatever happens. */
export const NOT_SAVED = "save_failed";
/** No answer came. Whether it arrived, and whether it is on disk, is not known. */
export const NO_REPLY = "no_reply";
/** The computer with the tasks could not be reached, so nothing was sent. */
export const OFFLINE = "host_offline";
const AGAIN_MS = 6000;
/** From here on it is said that something the task shows already is not safe yet. */
const LATE_MS = 1500;
/** Refused for good: only its words can still be used. */
const OVER = new Set(["request_expired", "request_conflict"]);
export const canRetry = (i: Pick<Unsent<unknown>, "error">): boolean => i.error !== "no_task" && !OVER.has(i.error ?? "");
/** What goes along with this try (src/shared/request-ledger.ts). */
export const stampOf = (i: Unsent<unknown>, now = Date.now()): RequestStamp => ({ createdAt: i.at, sentAt: now, ...i.seenHost, ...(typeof i.confirmed === "number" && now - i.confirmed <= FRESH_MS ? { confirmed: true } : {}) });

export type OutboxDeps<P> = {
  send: (item: Unsent<P>) => Promise<{ ok: true } | { error: string; renew?: true }>;
  /** What was last heard of the computer with the tasks. */
  host?: () => Pick<RequestStamp, "hostSeen" | "ledger">;
  changed: (lane: string) => void;
  /** Writes them down. Returns the ids of those that could not be. */
  store: (items: readonly Unsent<P>[]) => ReadonlySet<string>;
  now?: () => number;
};

export class Outbox<P> {
  private items: Unsent<P>[] = [];
  private readonly now: () => number;
  private loose: ReadonlySet<string> = new Set();
  private readonly asking = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: OutboxDeps<P>) {
    this.now = deps.now ?? Date.now;
  }

  add(lane: string, text: string, files: readonly string[], payload: P): Unsent<P> {
    const item: Unsent<P> = { id: crypto.randomUUID(), lane, text, files: [...files], at: this.now(), state: "waiting", ...(this.deps.host ? { seenHost: this.deps.host() } : {}), payload };
    this.items.push(item);
    this.pump(lane);
    this.tell(lane);
    return item;
  }

  /** What is still to be shown of a lane. */
  of(lane: string): Unsent<P>[] {
    return this.open().filter((i) => i.lane === lane);
  }
  /** Everything of all lanes that is still to be shown. What the task shows itself is left out only while nothing is wrong with it. */
  open(): Unsent<P>[] {
    return this.items.filter((i) => !i.seen || i.state === "failed" || (i.late && i.state !== "accepted"));
  }
  /** Only in memory: it is gone when the app is closed before the service has it. */
  isLoose(id: string): boolean {
    return this.loose.has(id) && this.items.some((i) => i.id === id && i.state !== "accepted");
  }

  /** The user wants it now, however old it is. */
  retry(id: string): void {
    const item = this.items.find((i) => i.id === id);
    if (item?.state !== "failed" || !canRetry(item)) return;
    if (item.renew) {
      item.id = crypto.randomUUID();
      item.at = this.now();
      if (this.deps.host) item.seenHost = this.deps.host();
      delete item.renew;
      delete item.confirmed;
    } else item.confirmed = this.now();
    this.send(item);
  }
  /** The computer with the tasks can be reached again. What was not taken only for that goes out as it was written: how old it is, is judged there. */
  wake(): void {
    for (const i of this.items.filter((x) => x.state === "failed" && (x.error === OFFLINE || x.error === NO_REPLY))) this.send(i);
  }
  private send(item: Unsent<P>): void {
    item.state = "waiting";
    delete item.error;
    this.pump(item.lane);
    this.tell(item.lane);
  }

  /** Takes back what has not gone out. What is on its way, or has arrived, can no longer be taken back. */
  take(id: string): Unsent<P> | undefined {
    const item = this.items.find((i) => i.id === id);
    // What the task has already would only be said twice.
    if (!item || item.seen || item.error === NOT_SAVED || (item.state !== "failed" && item.state !== "waiting")) return;
    this.drop(item);
    this.pump(item.lane);
    this.tell(item.lane);
    return item;
  }

  /** The task shows these itself. That alone does not make them safe: the task may have them in memory only. */
  seen(lane: string, has: (id: string) => boolean): void {
    for (const i of this.items.filter((x) => x.lane === lane && !x.seen && has(x.id))) {
      i.seen = true;
      // It arrived, only the answer did not. Asked again under its id, the service says when it is on disk.
      if (i.state === "failed") this.again(i, 0);
    }
  }

  /** What an earlier run of the app, or of the window, left behind. `known`: the service has it. `keep`: false for what no longer has a place. */
  resume(left: readonly Unsent<P>[], known: (item: Unsent<P>) => boolean, keep: (item: Unsent<P>) => boolean): void {
    const mine = new Set(this.items.map((i) => i.id));
    const back = left.filter((i) => !mine.has(i.id) && keep(i)).map((i): Unsent<P> => {
      const { error, late: _, ...item } = i;
      // Has it, but perhaps not on disk: only the window may have been closed. To ask is harmless.
      if (known(i)) return { ...item, state: "waiting", seen: true };
      if (i.state === "failed" && error !== NOT_SAVED) return { ...i, seen: false };
      if (this.now() - i.at > FRESH_MS) return { ...item, state: "failed", error: "interrupted", seen: false };
      return { ...item, state: "waiting", seen: false };
    });
    this.items = [...back, ...this.items];
    for (const lane of new Set(back.map((i) => i.lane))) {
      this.pump(lane);
      this.deps.changed(lane);
    }
    this.store();
  }

  private store(): void {
    const was = this.loose;
    this.loose = this.deps.store(this.items);
    for (const lane of new Set(this.items.filter((i) => was.has(i.id) !== this.loose.has(i.id)).map((i) => i.lane))) this.deps.changed(lane);
  }
  /** Asks once more, by itself. */
  private again(item: Unsent<P>, ms: number): void {
    if (this.asking.has(item.id)) return;
    this.asking.set(item.id, setTimeout(() => {
      this.asking.delete(item.id);
      if (item.state === "failed" && this.items.includes(item)) this.send(item);
    }, ms));
  }

  private drop(item: Unsent<P>): void {
    this.items = this.items.filter((i) => i !== item);
  }

  private tell(lane: string): void {
    this.store();
    this.deps.changed(lane);
  }

  private pump(lane: string): void {
    // A failed one holds up those behind it: they may build on it, and must not overtake it.
    const next = this.items.find((i) => i.lane === lane && i.state !== "accepted");
    if (next?.state !== "waiting") return;
    next.state = "sending";
    // Written down before it leaves.
    this.store();
    void this.deliver(next);
  }

  private async deliver(item: Unsent<P>): Promise<void> {
    let r: { ok: true } | { error: string; renew?: true };
    const late = setTimeout(() => {
      item.late = true;
      this.deps.changed(item.lane);
    }, LATE_MS);
    try {
      r = await this.deps.send(item);
    } catch {
      // Nobody knows whether it arrived. The same id makes another try harmless.
      r = { error: NO_REPLY };
    }
    clearTimeout(late);
    if ("ok" in r) this.accept(item);
    else {
      item.state = "failed";
      item.error = r.error;
      if (r.renew) item.renew = true;
      // The task has it, so nobody has to decide anything: it is asked again until it is known to be on disk.
      if (r.error === NOT_SAVED || (item.seen && r.error === NO_REPLY)) this.again(item, AGAIN_MS);
    }
    this.tell(item.lane);
  }

  /** Only for an answer of the service: it comes when the message is on disk. */
  private accept(item: Unsent<P>): void {
    item.state = "accepted";
    delete item.error;
    setTimeout(() => {
      this.drop(item);
      this.tell(item.lane);
    }, KEEP_MS);
    this.pump(item.lane);
  }
}

/** Writes down as much as there is room for, the largest left out first. Returns the ids that are not on disk. */
export function writeOutbox<P>(items: readonly Unsent<P>[], write: (raw: string) => void): Set<string> {
  const out = new Set<string>();
  let rest = [...items];
  for (;;) {
    try {
      write(JSON.stringify(rest));
      return out;
    } catch {
      if (!rest.length) return new Set(items.map((i) => i.id));
      const size = (i: Unsent<P>): number => JSON.stringify(i).length;
      const big = rest.reduce((a, b) => (size(b) > size(a) ? b : a));
      out.add(big.id);
      rest = rest.filter((i) => i !== big);
    }
  }
}

/** What can be read of a stored outbox. */
export function readOutbox<P>(raw: string | null): Unsent<P>[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(list)
      ? list.filter((i): i is Unsent<P> => Boolean(i) && typeof i.id === "string" && typeof i.lane === "string" && typeof i.text === "string" && Array.isArray(i.files) && typeof i.at === "number" && Boolean(i.payload))
      : [];
  } catch {
    return [];
  }
}
