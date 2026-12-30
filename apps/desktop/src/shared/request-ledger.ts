/**
 * Which requests of the user this computer has taken over, so that one that is sent again runs only once.
 * Kept in the same file as the tasks: either both are on disk, or neither is.
 *
 * Two questions that must not be mixed up: "could it run twice" is answered by this list, with the clock of the computer
 * that keeps it; "do they still want it" by the clock of the device the request was written on, against itself.
 */
const DAY = 24 * 3_600_000;
/** What was written longer ago than this is not run without asking. The outbox goes by it as well. */
export const FRESH_MS = 10 * 60_000;
/** And after this not at all. */
export const EXPIRE_MS = 30 * DAY;
/** A finished request is remembered for so long. Never forgotten by number. */
export const KEEP_MS = 90 * DAY;
/** A clock that is further ahead than this of when it was last looked at may be wrong: nothing is forgotten by it... */
export const JUMP_MS = 30 * DAY;
/** ...until it has gone on from there for so long. */
const SETTLE_MS = DAY;

/** What a device sends along with a request. Without any of it: an app from before there was one. */
export type RequestStamp = {
  /** When the user sent it, by the clock of the device. Stays the same with every further try. */
  createdAt?: number;
  /** When this try goes out, by the same clock. */
  sentAt?: number;
  /** The last that was heard of the clock of this computer before the request was made. */
  hostSeen?: number;
  /** The list it was made for. */
  ledger?: string;
  /** The user has just said that they still want it. */
  confirmed?: boolean;
};

export type RequestRow = {
  id: string;
  /** Of what was asked for. "": taken over from an earlier version, where it is not known. */
  hash: string;
  kind: string;
  taskId?: string;
  /** Missing: taken, and it is not known how it went. */
  result?: Record<string, unknown>;
  at: number;
  endedAt?: number;
};

export type LedgerState = {
  id: string;
  /** The latest time this computer has seen. */
  seenAt: number;
  /** The clock was found far ahead then, and is not believed yet. */
  ahead?: number;
  rows: RequestRow[];
};

/** `renew`: what was sent before may have run, so it can only go out again as a new request. */
export type RequestRefusal = { error: "request_conflict" | "request_confirm" | "request_expired"; renew?: true };
export type Verdict = { take: true } | { row: RequestRow } | RequestRefusal;

const time = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

/** Only what belongs into it, whatever a device sent. */
export function cleanStamp(raw: unknown): RequestStamp | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const [createdAt, sentAt, hostSeen] = [time(o.createdAt), time(o.sentAt), time(o.hostSeen)];
  return {
    ...(createdAt ? { createdAt } : {}), ...(sentAt ? { sentAt } : {}), ...(hostSeen ? { hostSeen } : {}),
    ...(typeof o.ledger === "string" ? { ledger: o.ledger.slice(0, 80) } : {}), ...(o.confirmed === true ? { confirmed: true } : {}),
  };
}

export function createLedger(saved: LedgerState | undefined, deps: { now: () => number; newId: () => string }) {
  const rows = new Map<string, RequestRow>((saved?.rows ?? []).filter((r) => r && typeof r.id === "string").map((r) => [r.id, r]));
  const id = saved?.id || deps.newId();
  let seenAt = saved?.seenAt || deps.now();
  let ahead = saved?.ahead;

  /** Never goes back. */
  const clock = (): number => Math.max(deps.now(), seenAt);
  /** Looks at the clock. False while it is not to be believed. */
  function look(): boolean {
    const t = deps.now();
    if (t <= seenAt) {
      // It was put right again.
      ahead = undefined;
      return true;
    }
    if (t - seenAt > JUMP_MS) {
      ahead ??= t;
      if (t < ahead) ahead = t;
      if (t - ahead < SETTLE_MS) return false;
    }
    ahead = undefined;
    seenAt = t;
    return true;
  }

  return {
    id,
    clock,
    /** The clock is far ahead of the last use: the user should look at it. */
    clockAhead: (): boolean => !look(),
    state(): LedgerState {
      look();
      return { id, seenAt, ...(ahead === undefined ? {} : { ahead }), rows: [...rows.values()] };
    },
    get: (request: string): RequestRow | undefined => rows.get(request),
    /** The first thing that applies decides. `strict`: a client that is known to send a stamp has to. */
    judge(request: string, hash: string, stamp?: RequestStamp, strict = false): Verdict {
      const row = rows.get(request);
      if (row) return row.hash && hash && row.hash !== hash ? { error: "request_conflict" } : { row };
      if (!stamp) return strict ? { error: "request_confirm", renew: true } : { take: true };
      if (stamp.ledger !== id) return { error: "request_confirm", renew: true };
      // It may have run and been forgotten since.
      if (!stamp.hostSeen || clock() - stamp.hostSeen >= KEEP_MS) return { error: "request_confirm", renew: true };
      const age = stamp.createdAt && stamp.sentAt ? stamp.sentAt - stamp.createdAt : -1;
      if (age < 0) return { error: "request_confirm", renew: true };
      if (age > EXPIRE_MS) return { error: "request_expired" };
      return age <= FRESH_MS || stamp.confirmed ? { take: true } : { error: "request_confirm" };
    },
    /** Only looks. `null`: it has not arrived here. */
    status(request: string, hash = "", ledger?: string): { row: RequestRow } | RequestRefusal | null {
      const row = rows.get(request);
      if (row) return row.hash && hash && row.hash !== hash ? { error: "request_conflict" } : { row };
      return ledger !== undefined && ledger !== id ? { error: "request_confirm", renew: true } : null;
    },
    /** Taken over. In the same turn as what it does, so that no save falls between the two. */
    note(row: Omit<RequestRow, "at"> & { at?: number }): void {
      rows.set(row.id, { ...row, at: row.at ?? clock() });
    },
    /** How it went. */
    settle(request: string, result: Record<string, unknown>, taskId?: string): void {
      const row = rows.get(request);
      if (row) Object.assign(row, { result, endedAt: clock(), ...(taskId ? { taskId } : {}) });
    },
    /** Nothing came of it: the same request may be sent again. */
    drop(request: string): void {
      rows.delete(request);
    },
    /** Forgets what ended long ago. `open`: its task still goes on. */
    prune(open: (row: RequestRow) => boolean): number {
      if (!look()) return 0;
      const before = rows.size;
      for (const r of rows.values()) if (r.result && r.endedAt && clock() - r.endedAt > KEEP_MS && !open(r)) rows.delete(r.id);
      return before - rows.size;
    },
  };
}
export type RequestLedger = ReturnType<typeof createLedger>;
