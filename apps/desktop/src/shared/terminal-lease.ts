/**
 * Who may type into the terminal of a session. Everybody who is connected sees what it shows; one connection types.
 * Kept in memory only: when the host starts again its sessions have ended too. It keeps devices of the same person from
 * typing into each other's lines. It is no protection against another user.
 */
export const BEAT_MS = 10_000;
/** So long without a sign of life, and it is free again. */
export const LOST_MS = 30_000;
/** So long without a key, and it is free again. */
export const IDLE_MS = 5 * 60_000;

export type Holder = { connection: string; name: string };
/** `no`: goes up each time it is given out. What comes with an older one was typed before somebody else took over. */
export type Lease = Holder & { no: number };

export function createLeases(now: () => number = Date.now) {
  const held = new Map<string, Lease & { beatAt: number; keyAt: number }>();
  let last = 0;
  const current = (card: string): (Lease & { beatAt: number; keyAt: number }) | undefined => {
    const x = held.get(card);
    if (x && (now() - x.beatAt > LOST_MS || now() - x.keyAt > IDLE_MS)) held.delete(card);
    return held.get(card);
  };
  const plain = ({ connection, name, no }: Lease): Lease => ({ connection, name, no });
  return {
    holder: (card: string): Lease | null => { const x = current(card); return x ? plain(x) : null; },
    /** `force`: the person has confirmed that they take it from another device. */
    take(card: string, who: Holder, force = false): { ok: true; lease: Lease; from?: Lease } | { ok: false; by: Lease } {
      const x = current(card);
      if (x && x.connection === who.connection) return { ok: true, lease: plain(x) };
      if (x && !force) return { ok: false, by: plain(x) };
      const lease = { ...who, no: ++last };
      held.set(card, { ...lease, beatAt: now(), keyAt: now() });
      return { ok: true, lease, ...(x ? { from: plain(x) } : {}) };
    },
    beat(card: string, no: number): boolean {
      const x = current(card);
      if (x?.no !== no) return false;
      x.beatAt = now();
      return true;
    },
    /** Whether these keys may go in. */
    types(card: string, no: number, connection: string): boolean {
      const x = current(card);
      if (x?.no !== no || x.connection !== connection) return false;
      x.beatAt = x.keyAt = now();
      return true;
    },
    free(card: string, no: number): boolean {
      if (held.get(card)?.no !== no) return false;
      return held.delete(card);
    },
    /** The connection has ended: what it held. */
    left(connection: string): string[] {
      const cards = [...held].filter(([, x]) => x.connection === connection).map(([c]) => c);
      for (const c of cards) held.delete(c);
      return cards;
    },
    forget: (card: string): void => void held.delete(card),
  };
}
export type Leases = ReturnType<typeof createLeases>;
