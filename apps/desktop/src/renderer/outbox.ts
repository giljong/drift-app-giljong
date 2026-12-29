/**
 * What the user has sent and Drift has not taken over yet. The screen shows a message the moment it is sent; this is
 * what keeps it from getting lost: it is written down before it goes out, stays until its task has it on disk, and is
 * sent again under the same id, which the service takes only once.
 */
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
  /** The task shows it itself by now. */
  seen?: boolean;
  payload: P;
};

/** Longer than it takes until the task has been read again with it. */
const KEEP_MS = 5000;
/** The task has it, but only in memory: until it is on disk it is asked again, so that it survives whatever happens. */
export const NOT_SAVED = "save_failed";
const AGAIN_MS = 6000;
/** What was left behind longer ago than this is not sent without asking. */
const STALE_MS = 10 * 60_000;

export type OutboxDeps<P> = {
  send: (item: Unsent<P>) => Promise<{ ok: true } | { error: string }>;
  changed: (lane: string) => void;
  store: (items: readonly Unsent<P>[]) => void;
  now?: () => number;
};

export class Outbox<P> {
  private items: Unsent<P>[] = [];
  private readonly now: () => number;

  constructor(private readonly deps: OutboxDeps<P>) {
    this.now = deps.now ?? Date.now;
  }

  add(lane: string, text: string, files: readonly string[], payload: P): Unsent<P> {
    const item: Unsent<P> = { id: crypto.randomUUID(), lane, text, files: [...files], at: this.now(), state: "waiting", payload };
    this.items.push(item);
    this.pump(lane);
    this.tell(lane);
    return item;
  }

  /** What is still to be shown of a lane. */
  of(lane: string): Unsent<P>[] {
    return this.items.filter((i) => i.lane === lane && !i.seen);
  }
  /** Everything of all lanes that is still to be shown. */
  open(): Unsent<P>[] {
    return this.items.filter((i) => !i.seen);
  }

  retry(id: string): void {
    const item = this.items.find((i) => i.id === id);
    if (item?.state !== "failed") return;
    item.state = "waiting";
    delete item.error;
    this.pump(item.lane);
    this.tell(item.lane);
  }

  /** Takes back what has not gone out. What is on its way, or has arrived, can no longer be taken back. */
  take(id: string): Unsent<P> | undefined {
    const item = this.items.find((i) => i.id === id);
    if (item?.error === NOT_SAVED) return;
    if (!item || (item.state !== "failed" && item.state !== "waiting")) return;
    this.drop(item);
    this.pump(item.lane);
    this.tell(item.lane);
    return item;
  }

  /** The task shows these itself. */
  seen(lane: string, has: (id: string) => boolean): void {
    for (const i of this.items.filter((x) => x.lane === lane && !x.seen && has(x.id))) {
      if (i.error === NOT_SAVED) continue;
      i.seen = true;
      // It arrived after all, only the answer did not. What stands behind it goes on.
      if (i.state === "failed") {
        this.accept(i);
        this.tell(lane);
      }
    }
  }

  /** What an earlier run of the app left behind. `known`: the service has it already. `keep`: false for what no longer has a place. */
  resume(left: readonly Unsent<P>[], known: (item: Unsent<P>) => boolean, keep: (item: Unsent<P>) => boolean): void {
    const mine = new Set(this.items.map((i) => i.id));
    const back = left.filter((i) => !mine.has(i.id) && (i.error === NOT_SAVED || !known(i)) && keep(i)).map((i): Unsent<P> =>
      // Taken over but not in the state on disk: the app ended before it was saved.
      i.error === NOT_SAVED && (known(i) || this.now() - i.at <= STALE_MS) ? { ...i, state: "waiting", error: undefined, seen: false } : i.state === "failed" && i.error !== NOT_SAVED ? { ...i } : this.now() - i.at > STALE_MS ? { ...i, state: "failed", error: "interrupted", seen: false } : { ...i, state: "waiting", seen: false });
    this.items = [...back, ...this.items];
    for (const lane of new Set(back.map((i) => i.lane))) {
      this.pump(lane);
      this.deps.changed(lane);
    }
    this.deps.store(this.items);
  }

  private drop(item: Unsent<P>): void {
    this.items = this.items.filter((i) => i !== item);
  }

  private tell(lane: string): void {
    this.deps.store(this.items);
    this.deps.changed(lane);
  }

  private pump(lane: string): void {
    // A failed one holds up those behind it: they may build on it, and must not overtake it.
    const next = this.items.find((i) => i.lane === lane && i.state !== "accepted");
    if (next?.state !== "waiting") return;
    next.state = "sending";
    // Written down before it leaves.
    this.deps.store(this.items);
    void this.deliver(next);
  }

  private async deliver(item: Unsent<P>): Promise<void> {
    let r: { ok: true } | { error: string };
    try {
      r = await this.deps.send(item);
    } catch {
      // Nobody knows whether it arrived. The same id makes another try harmless.
      r = { error: "no_reply" };
    }
    if ("error" in r && (!item.seen || r.error === NOT_SAVED)) {
      item.state = "failed";
      item.error = r.error;
      if (r.error === NOT_SAVED) {
        // The task may show it already. That it is not safe yet is still to be seen.
        item.seen = false;
        setTimeout(() => this.retry(item.id), AGAIN_MS);
      }
    } else this.accept(item);
    this.tell(item.lane);
  }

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
