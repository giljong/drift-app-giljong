/**
 * Follows the sessions of tasks through the files their CLIs write anyway. Only
 * what was added since the last look is read, and only when something says that
 * there is news: a hook, or (Codex has none while it works) the size of its log.
 */
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { liveOf, type ActivityLog, type Live, type PlanItem, type Step } from "../../src/shared/activity";
import { speaksAcp, type TaskSession } from "../../src/shared/task-core";
import { maskCommand } from "../../src/shared/secrets";
import { maskSecrets } from "../../src/shared/task-handoff";
import { createStepReader, rec, type Row, type StepReader } from "./steps";
import { sessionFiles } from "./usage";

/** How much of a long record is read the first time. */
const FIRST_BYTES = 1024 * 1024;
const NEWS_MS = 300;
const WATCH_MS = 2000;
const KEEP = 60;

type Follow = { file: string; at: number; rest: Buffer; reader: StepReader; busy: Promise<void>; used: number };
type Subject = { sessions: TaskSession[]; working: boolean };

export type ActivityDeps = {
  subject: (taskId: string) => Subject | null;
  /** null: nothing is known any more. */
  changed: (taskId: string, live: Live | null) => void;
  files?: (s: TaskSession) => string[];
  /** Codex names its conversation only after the first turn; until then its log is found by what it was told. */
  find?: (s: TaskSession, taskId: string) => string;
  /** Where what an ACP agent did is kept: it has no record of its own that Drift can read. */
  record?: (taskId: string) => string;
  now?: () => number;
};
type Protocol = { steps: Array<Step & { id?: string }>; plan: PlanItem[]; session?: string };

const readable = (s: TaskSession): boolean => !s.remote && (s.agent === "claude" || s.agent === "codex");

export function createActivity(deps: ActivityDeps) {
  const now = deps.now ?? Date.now;
  const files = deps.files ?? sessionFiles;
  const follows = new Map<string, Follow>();
  /** Tool calls told by hooks, of CLIs that keep no record Drift can read. */
  const told = new Map<string, Step[]>();
  /** What agents told over ACP, all of it. */
  const protocol = new Map<string, Protocol>();
  const live = new Map<string, Live>();
  /** Whose doing `live` is. */
  const shown = new Map<string, string>();
  const news = new Map<string, NodeJS.Timeout>();
  const watched = new Set<string>();
  let timer: NodeJS.Timeout | null = null;

  const found = new Map<string, string>();
  function named(s: TaskSession, taskId: string): TaskSession {
    if (s.sessionId || !readable(s)) return s;
    const id = found.get(s.cardId) ?? deps.find?.(s, taskId) ?? "";
    if (id) found.set(s.cardId, id);
    return { ...s, sessionId: id };
  }

  const keyOf = (s: TaskSession): string => `${s.agent}|${s.configDir ?? ""}|${s.sessionId}`;

  function follow(s: TaskSession): Follow | null {
    const key = keyOf(s);
    const known = follows.get(key);
    if (known) {
      known.used = now();
      return known;
    }
    const file = files(s)[0];
    if (!file) return null;
    const f: Follow = { file, at: -1, rest: Buffer.alloc(0), reader: createStepReader(s.agent === "codex"), busy: Promise.resolve(), used: now() };
    follows.set(key, f);
    if (follows.size > KEEP) {
      const oldest = [...follows].sort((a, b) => a[1].used - b[1].used)[0]!;
      follows.delete(oldest[0]);
    }
    return f;
  }

  async function more(f: Follow): Promise<void> {
    const { size } = await stat(f.file);
    if (f.at >= 0 && size <= f.at) return;
    const from = f.at < 0 ? Math.max(0, size - FIRST_BYTES) : f.at;
    const cut = f.at < 0 && from > 0;
    const fh = await open(f.file, "r");
    let buf: Buffer;
    try {
      buf = Buffer.alloc(size - from);
      const { bytesRead } = await fh.read(buf, 0, buf.length, from);
      buf = buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
    f.at = from + buf.length;
    let data = Buffer.concat([f.rest, buf]);
    if (cut) data = data.subarray(data.indexOf(10) + 1);
    // The last line may be half written; it waits for its end, bytes and all.
    const last = data.lastIndexOf(10) + 1;
    f.rest = Buffer.from(data.subarray(last));
    const rows: Row[] = [];
    for (const line of data.toString("utf8", 0, last).split("\n")) {
      if (!line.trim()) continue;
      try {
        rows.push(rec(JSON.parse(line)));
      } catch {
        /* not a record */
      }
    }
    f.reader.push(rows);
  }
  const catchUp = (f: Follow): Promise<void> => (f.busy = f.busy.then(() => more(f)).catch(() => undefined));

  /** When each task got something new to do: what its AI did before that is not what happens now. */
  const since = new Map<string, number>();
  function tell(taskId: string, next: Live | undefined): void {
    if (next && next.at && next.at < (since.get(taskId) ?? 0)) return;
    if (!next || JSON.stringify(live.get(taskId)) === JSON.stringify(next)) return;
    live.set(taskId, next);
    deps.changed(taskId, next);
  }

  async function look(taskId: string): Promise<void> {
    const last = deps.subject(taskId)?.sessions.at(-1);
    const s = last && named(last, taskId);
    if (!s || !readable(s) || !s.sessionId) return;
    const f = follow(s);
    if (!f) return;
    await catchUp(f);
    tell(taskId, liveOf(f.reader.steps(), f.reader.plan()));
  }

  /** Something happened in the task's session. Many calls in a row are one look. */
  function poke(taskId: string): void {
    if (news.has(taskId)) return;
    const h = setTimeout(() => {
      news.delete(taskId);
      void look(taskId);
    }, NEWS_MS);
    h.unref?.();
    news.set(taskId, h);
  }

  /** Its AI was given something new, such as the next round of a review. */
  function renew(taskId: string, at = now()): void {
    since.set(taskId, at);
    if (live.delete(taskId)) deps.changed(taskId, null);
  }

  /** The task changed: is its Codex at work, so that its log has to be watched? */
  function noteTask(taskId: string): void {
    const t = deps.subject(taskId);
    const s = t?.sessions.at(-1);
    // Another session: what the one before it did last is not what happens now.
    const session = s ? `${s.cardId}|${s.startedAt}` : "";
    if (shown.has(taskId) && shown.get(taskId) !== session && s) renew(taskId, s.startedAt);
    shown.set(taskId, session);
    if (t?.working && s?.agent === "codex" && !s.remote) watched.add(taskId);
    else if (watched.delete(taskId)) poke(taskId);
    if (watched.size && !timer) {
      timer = setInterval(() => watched.forEach((id) => void look(id)), WATCH_MS);
      timer.unref?.();
    } else if (!watched.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function protocolOf(taskId: string): Protocol {
    let p = protocol.get(taskId);
    if (p) return p;
    p = { steps: [], plan: [] };
    protocol.set(taskId, p);
    try {
      const file = deps.record?.(taskId) ?? "";
      const was = readFileSync(file, "utf8");
      const steps: Step[] = [];
      // An earlier version may have written down what today's rules hide: put right once, in the file too.
      const now = was.split("\n").filter(Boolean).map((line) => {
        try {
          const step = JSON.parse(line, (_k, v: unknown) => (typeof v === "string" ? maskSecrets(v) : v)) as Step;
          if (step.kind === "tool" && /^(?:Bash|exec|shell)/i.test(step.tool ?? "")) step.text = maskCommand(step.text);
          steps.push(step);
          return `${JSON.stringify(step)}\n`;
        } catch {
          // Cut off when it was written, maybe with a whole step behind it: not shown, but not thrown away either.
          return `${maskSecrets(line)}\n`;
        }
      }).join("");
      p.steps.push(...steps.slice(-400));
      if (now !== was) {
        writeFileSync(`${file}.tmp`, now, "utf8");
        renameSync(`${file}.tmp`, file);
      }
    } catch {
      /* nothing kept, or a half-written end */
    }
    return p;
  }
  /** Finished steps only: each is written once. */
  function keep(taskId: string, { id: _id, ...s }: Step & { id?: string }): void {
    try {
      if (deps.record) appendFileSync(deps.record(taskId), `${JSON.stringify(s)}\n`, "utf8");
    } catch {
      /* the list in memory still has it */
    }
  }

  /** Call numbers count within one session, and a plan is that session's: what an earlier one left open is not known any more. */
  function turnTo(taskId: string, p: Protocol): string {
    const s = deps.subject(taskId)?.sessions.at(-1);
    const session = s ? `${s.cardId}|${s.agent}|${s.startedAt}|${s.sessionId}` : "";
    if (p.session !== undefined && p.session !== session) {
      for (const x of p.steps) if (x.state === "run") delete x.state;
      p.plan = [];
    }
    p.session = session;
    return session;
  }

  return {
    poke,
    renew: (taskId: string): void => renew(taskId),
    /** A step or the newest state of one, from an agent that speaks ACP. */
    noteStep(taskId: string, given: Step & { id?: string }): void {
      const p = protocolOf(taskId);
      const session = turnTo(taskId, p);
      const step = given.id ? { ...given, id: `${session}#${given.id}` } : given;
      const over = (s: Step): boolean => s.kind !== "tool" || s.state === "ok" || s.state === "fail";
      const last = step.id ? [...p.steps].reverse().find((s) => s.id === step.id) : undefined;
      // Begins again under a number that is through: another call.
      const old = last && over(last) && !over(step) ? undefined : last;
      const at = old?.at ?? now();
      const next = { ...step, at, ...(old && over(step) ? { ms: Math.max(0, now() - at) } : {}) };
      const wasOver = old && over(old);
      if (old) Object.assign(old, next);
      else p.steps.push(next);
      if (p.steps.length > 600) p.steps.shift();
      if (over(next) && !wasOver) keep(taskId, next);
      tell(taskId, liveOf(p.steps, p.plan));
    },
    notePlan(taskId: string, plan: PlanItem[]): void {
      const p = protocolOf(taskId);
      turnTo(taskId, p);
      p.plan = plan;
      tell(taskId, liveOf(p.steps, p.plan));
    },
    noteTask,
    /** A call a hook told of, for a CLI without a readable record. */
    noteCall(taskId: string, call: { tool: string; text: string; out?: string }): void {
      const s = deps.subject(taskId)?.sessions.at(-1);
      if (!s || readable(s)) return;
      const list = told.get(taskId) ?? [];
      list.push({ kind: "tool", tool: call.tool, text: call.text.slice(0, 300), at: now(), ...(call.out ? { out: call.out.slice(0, 1600) } : {}) });
      if (list.length > 200) list.shift();
      told.set(taskId, list);
      tell(taskId, liveOf(list, []));
    },
    live: (): Record<string, Live> => Object.fromEntries(live),
    /** Everything known of a task's sessions, oldest first. */
    async log(taskId: string): Promise<ActivityLog> {
      const all = (deps.subject(taskId)?.sessions ?? []).map((s) => named(s, taskId));
      const out: ActivityLog = { steps: [], plan: [], source: "none" };
      const seen = new Set<string>();
      for (const s of all) {
        if (!readable(s) || !s.sessionId || seen.has(keyOf(s))) continue;
        seen.add(keyOf(s));
        const f = follow(s);
        if (!f) continue;
        await catchUp(f);
        // What another AI left open is not what goes on now, nor is its plan.
        const now = s === all.at(-1);
        out.steps.push(...f.reader.steps().map((x) => (x.state === "run" && !now ? { ...x, state: undefined } : x)));
        out.plan = now ? f.reader.plan() : [];
        out.source = "log";
      }
      if (all.some((s) => speaksAcp(s.agent))) {
        const p = protocolOf(taskId);
        turnTo(taskId, p);
        out.steps = [...out.steps, ...p.steps.map(({ id: _id, ...s }) => s)].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
        if (speaksAcp(all.at(-1)!.agent)) out.plan = p.plan;
        out.source = "log";
      }
      const calls = told.get(taskId);
      if (calls) {
        out.steps = [...out.steps, ...calls].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
        if (out.source === "none") out.source = "calls";
      }
      return { ...out, steps: out.steps.slice(-600) };
    },
    dispose(): void {
      if (timer) clearInterval(timer);
      timer = null;
      news.forEach((h) => clearTimeout(h));
      news.clear();
    },
  };
}
export type Activity = ReturnType<typeof createActivity>;
