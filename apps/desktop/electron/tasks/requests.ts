/** Requests that run once: what one is about, and what is answered when it comes again. */
import { createHash } from "node:crypto";
import path from "node:path";
import { cleanStamp, type RequestLedger } from "../../src/shared/request-ledger";

/** `strict`: from a client that always sends a stamp. */
export type Asked = { requestId?: unknown; stamp?: unknown; strict?: boolean };
export type Failed = { error: string; renew?: true };

const ID_RE = /^[\w:-]{1,160}$/;
/** The same words, folder and file names. A file may have been sent again under another path, or be gone from the device by now. */
export function hashOfRequest(kind: string, what: Record<string, unknown>, files: readonly (string | { name?: string; path?: string })[] = []): string {
  const names = files.map((f) => (typeof f === "string" ? path.basename(f) : (f.name ?? path.basename(f.path ?? ""))));
  const plain = (v: unknown): unknown => (typeof v === "string" ? v.trim().normalize("NFC") : (v ?? null));
  const all = Object.entries(what).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, plain(v)]);
  return createHash("sha256").update(JSON.stringify([kind, all, names])).digest("hex").slice(0, 32);
}

export type RequestStatus = { id: string; state: "running" | "done" | "unknown" | "missing" | "confirm"; result?: Record<string, unknown> };

export function createRequests(deps: { ledger: RequestLedger; prune: () => void }) {
  /** What is being done right now: the same request on another connection waits for the same answer. */
  const running = new Map<string, { hash: string; answer: Promise<unknown> }>();

  /**
   * `run` gets `taken`, to be called in the same turn as what it does. What it answers with an error was not taken over,
   * and may be sent again under the same number.
   */
  function once<T extends object>(kind: string, asked: Asked, hash: string, run: (taken: (taskId?: string) => void) => T): T | Failed;
  function once<T extends object>(kind: string, asked: Asked, hash: string, run: (taken: (taskId?: string) => void) => Promise<T>): Promise<T | Failed>;
  function once<T extends object>(kind: string, asked: Asked, hash: string, run: (taken: (taskId?: string) => void) => T | Promise<T>): T | Failed | Promise<T | Failed> {
    const id = asked.requestId;
    if (id === undefined) return asked.strict ? { error: "bad_request" } : run(() => undefined);
    if (typeof id !== "string" || !ID_RE.test(id)) return { error: "bad_request" };
    const on = running.get(id);
    if (on) return on.hash === hash ? (on.answer as Promise<T>) : { error: "request_conflict" };
    const v = deps.ledger.judge(id, hash, cleanStamp(asked.stamp), asked.strict);
    if ("error" in v) return v;
    if ("row" in v) return (v.row.result ? { ...v.row.result, ...(kind === "create" ? { already: true } : {}) } : { error: "unknown_result" }) as T | Failed;
    const end = (r: T): T => {
      if ("error" in r) deps.ledger.drop(id);
      else {
        const { unsaved: _u, already: _a, ...kept } = r as Record<string, unknown>;
        deps.ledger.settle(id, kept, typeof kept.id === "string" ? kept.id : undefined);
        deps.prune();
      }
      return r;
    };
    const r = run((taskId) => deps.ledger.note({ id, hash, kind, ...(taskId ? { taskId } : {}) }));
    if (!(r instanceof Promise)) return end(r);
    const answer = r.then(end, (err: unknown) => { deps.ledger.drop(id); throw err; }).finally(() => running.delete(id));
    running.set(id, { hash, answer });
    return answer;
  }

  return {
    once,
    /** What became of requests a device has no answer for. Runs nothing. */
    status(list: unknown, ledger?: unknown): RequestStatus[] {
      return (Array.isArray(list) ? list : []).slice(0, 200).flatMap((x): RequestStatus[] => {
        const id = String((x as { id?: unknown })?.id ?? "");
        if (!ID_RE.test(id)) return [];
        if (running.has(id)) return [{ id, state: "running" }];
        const s = deps.ledger.status(id, "", typeof ledger === "string" ? ledger : undefined);
        if (!s) return [{ id, state: "missing" }];
        if ("error" in s) return [{ id, state: "confirm" }];
        return [s.row.result ? { id, state: "done", result: s.row.result } : { id, state: "unknown" }];
      });
    },
  };
}
export type Requests = ReturnType<typeof createRequests>;
