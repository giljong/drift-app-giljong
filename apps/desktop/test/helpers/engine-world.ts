import { vi } from "vitest";
import { createTaskEngine, type EngineState, type LaunchSpec, type OpenRequest } from "../../electron/tasks/engine";
import { normalizeSettings, type LocalVerify, type TreeSnapshot, type TurnError } from "../../src/shared/task-core";

/** The engine with a fake board, working tree and AI sessions. */
export function world(o: { split?: boolean; settings?: unknown; state?: EngineState; verify?: LocalVerify; paid?: string[]; deps?: Partial<Parameters<typeof createTaskEngine>[0]> } = {}) {
  let n = 0;
  const w = {
    opened: [] as OpenRequest[],
    prompts: {} as Record<string, string[]>,
    sent: [] as Array<{ taskId: string; text: string }>,
    interrupted: [] as string[],
    notices: [] as string[],
    tree: { git: true, head: "h", files: {} } as TreeSnapshot,
    /** File → its difference, when the test cares what changed. */
    diffs: {} as Record<string, { added: string[]; removed: string[] }>,
    tested: [] as string[],
    closed: [] as string[],
    turnError: null as TurnError | null,
    saved: { seq: 0, tasks: [] } as EngineState,
    openError: "",
    /** The conversation the CLI's own log knows. */
    found: "",
    /** Holds back the window's answer to "open". */
    openAnswer: null as Promise<{ error: string }> | null,
    tokens: {} as Record<string, string>,
    cards: {} as Record<string, string>,
    verify: o.verify ?? ({ status: "passed", summary: "ok" } as LocalVerify),
  };
  const e = createTaskEngine({
    settings: () => normalizeSettings(o.settings ?? {}),
    traits: (p) => ({ paid: Boolean(o.paid?.includes(p.id)) }),
    load: () => structuredClone(o.state ?? { seq: 0, tasks: [] }),
    save: (s) => { w.saved = structuredClone(s); },
    changed: () => undefined,
    open: async (r) => {
      if (w.openError) return { error: w.openError };
      w.opened.push(r);
      const spec = e.launchFor(r.cardId) as LaunchSpec;
      w.tokens[r.taskId] = spec.token;
      w.cards[r.taskId] = r.cardId;
      (w.prompts[r.taskId] ??= []).push(spec.prompt);
      if (w.openAnswer) return w.openAnswer;
      return { ok: true };
    },
    send: (cardId, text) => {
      w.sent.push({ taskId: e.taskByCard(cardId)!.id, text });
      return true;
    },
    pressEnter: () => undefined,
    interrupt: (cardId) => { w.interrupted.push(e.taskByCard(cardId)!.id); },
    snapshot: async () => structuredClone(w.tree),
    changedFiles: async (_c, a, b) =>
      [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].filter((f) => a.files[f] !== b.files[f]),
    changeDetails: async (_c, _from, files) => files.map((path) => ({ path, ...w.diffs[path] })),
    testedFiles: async () => w.tested,
    close: (cardId) => { w.closed.push(cardId); e.signal(cardId, { type: "closed" }); },
    turnError: async () => w.turnError,
    findSession: () => w.found,
    sessionTail: async (s) => `last words of ${s.agent}`,
    gitPlace: async () => ({ root: "/p", branch: "main", head: "abc", dirty: 2 }),
    verify: async () => w.verify,
    canSplit: async () => Boolean(o.split),
    addWorktree: async (_r, branch) => ({ path: `/wt/${branch}` }),
    taskDir: (id) => `/data/${id}`,
    freePort: async () => 5000 + ++n,
    notify: (t, k) => { w.notices.push(`${t.id}:${k}`); },
    newId: () => `id-${++n}-abcdefgh`,
    ...o.deps,
  });
  const settle = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); };
  const h = {
    ...w,
    w,
    e,
    settle,
    t: (id: string) => e.get(id)!,
    sig: async (id: string, type: "working" | "idle" | "closed" | "attention") => {
      e.signal(w.cards[id]!, { type });
      await settle();
    },
    sid: (id: string) => e.signal(w.cards[id]!, { type: "session-id", id: `sid-${id}` }),
    call: async (id: string, name: string, args: unknown) => {
      const r = await e.callTool(w.tokens[id]!, name, args);
      await settle();
      return r;
    },
    /** The AI starts its turn. */
    work: async (id: string) => { h.sid(id); await h.sig(id, "working"); },
    endTurn: async (id: string) => { await h.sig(id, "idle"); await settle(2000); },
    start: async (goal = "Do it", extra = {}) => {
      const r = e.create({ goal, cwd: "/p", ...extra });
      await settle();
      if ("error" in r) throw new Error(r.error);
      return r.id;
    },
    report: (id: string, o: object = {}) => h.call(id, "task_report", { summary: `완료 done ${id}`, ...o }),
    /** The reviewer looked at the page: Drift saved a picture. */
    look: (id: string) => e.addEvidence(w.tokens[id]!, `/data/${id}/screen.png`),
    pass: (id: string, o: object = {}) => {
      if (id.endsWith(".Q2")) h.look(id);
      return h.call(id, "qa_report", { verdict: "pass", summary: "정상 ok", cases: [{ name: "main", result: "pass" }], ...o });
    },
    failQa: (id: string, title = "Broken") => {
      if (id.endsWith(".Q2")) h.look(id);
      return h.call(id, "qa_report", { verdict: "fail", summary: "결함 bad", defects: [{ title, severity: "high", steps: "1", expected: "a", actual: "b" }] });
    },
  };
  return h;
}
