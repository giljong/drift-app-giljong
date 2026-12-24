/**
 * Task engine: turns one instruction into a lead session, optional subtasks,
 * independent QA and a result — by reacting to events (hooks, MCP calls, PTY
 * state, user actions). It never asks an AI for status and never polls one.
 *
 * All I/O comes in through `deps`, so the whole flow runs in unit tests.
 */
import {
  MAX_AI_MESSAGES,
  aggregateQa,
  canMove,
  childrenResultText,
  cleanText,
  decideStarts,
  defectsText,
  fingerprintOf,
  isFinished,
  isQaRole,
  isSettled,
  leadBrief,
  NUDGE_TEXT,
  normalizePolicy,
  parseDelegation,
  parseQaReport,
  parseReport,
  planQa,
  planRecheck,
  profileFor,
  qaBrief,
  qaRole,
  recheckText,
  sameDefects,
  titleFromGoal,
  workerBrief,
  type AgentProfile,
  type LocalVerify,
  type QaKind,
  type QaRound,
  type QaVerdict,
  type Task,
  type TaskAgent,
  type TaskMessage,
  type TaskOrigin,
  type TaskPolicy,
  type TaskReport,
  type TaskSettings,
  type TaskStatus,
  type TreeSnapshot,
  type WaitReason,
} from "../../src/shared/task-core";

export type LaunchSpec = {
  taskId: string;
  token: string;
  agent: TaskAgent;
  profile: AgentProfile;
  cwd: string;
  /** Resume this CLI session; empty = new one. */
  sessionId: string;
  prompt: string;
  permission: TaskPolicy["permission"];
  /** Folders the session may use besides cwd. */
  addDirs: string[];
  /** Product folder a reviewer must not edit. */
  readOnlyDir?: string;
  env: Record<string, string>;
};

export type OpenRequest = {
  taskId: string;
  rootId: string;
  cardId: string;
  title: string;
  cwd: string;
  agent: TaskAgent;
  sessionId: string;
};

export type SessionSignal =
  | { type: "working" }
  | { type: "attention"; text?: string }
  | { type: "idle" }
  | { type: "closed" }
  | { type: "session-id"; id: string };

export type EngineState = { seq: number; tasks: Task[] };

export type EngineDeps = {
  settings: () => TaskSettings;
  load: () => EngineState;
  save: (state: EngineState) => void;
  /** Something the UI shows changed. */
  changed: (rootIds: string[]) => void;
  /** Open the session's card on the board (main → renderer). */
  open: (req: OpenRequest) => Promise<{ ok: true } | { error: string }>;
  /** Type a message into a session, submitted. False when there is no PTY. */
  send: (cardId: string, text: string) => boolean;
  pressEnter: (cardId: string) => void;
  interrupt: (cardId: string) => void;
  snapshot: (cwd: string) => Promise<TreeSnapshot>;
  changedFiles: (cwd: string, from: TreeSnapshot, to: TreeSnapshot) => Promise<string[]>;
  changedLines: (cwd: string, from: TreeSnapshot, files: string[]) => Promise<number | undefined>;
  verify: (cwd: string) => Promise<LocalVerify>;
  addWorktree: (repo: string, branch: string) => Promise<{ path: string } | { error: string }>;
  /** Existing folder for a task's evidence and scratch files. */
  taskDir: (taskId: string) => string;
  freePort: () => Promise<number>;
  /** User-facing notice (OS notification / toast). */
  /** The profile's CLI is installed / reachable. */
  usable?: (profile: AgentProfile) => boolean;
  notify: (task: Task, kind: "done" | "needsUser" | "failed") => void;
  newId: () => string;
  now?: () => number;
};

const START_TIMEOUT_MS = 25_000;
const SUBMIT_CHECK_MS = 8_000;
const TURN_END_MS = 1_500;
const MAX_EVENTS = 200;
const MAX_FINISHED_ROOTS = 200;

export type CreateInput = {
  goal: string;
  title?: string;
  cwd: string;
  doneCriteria?: string[];
  profileId?: string;
  policy?: Partial<TaskPolicy>;
  origin?: TaskOrigin;
  relatedIds?: string[];
  /** Work in a new git worktree instead of the folder itself. */
  worktree?: boolean;
};

export type Result<T = object> = ({ ok: true } & T) | { error: string };

export function createTaskEngine(deps: EngineDeps) {
  const now = deps.now ?? Date.now;
  const loaded = deps.load();
  let seq = loaded.seq;
  const tasks = new Map<string, Task>(loaded.tasks.map((t) => [t.id, t]));
  const byCard = new Map<string, string>();
  const tokens = new Map<string, string>();
  const launches = new Map<string, LaunchSpec>();
  /** Root id → the gate run in progress; a stale run stops when this moves on. */
  const gates = new Map<string, number>();
  const timers = new Map<string, NodeJS.Timeout>();
  const dirty = new Set<string>();
  let flushQueued = false;
  let ticking = false;
  let tickAgain = false;

  // ── bookkeeping ───────────────────────────────────────────────────────

  function touch(t: Task): void {
    t.updatedAt = now();
    dirty.add(t.rootId);
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => {
      flushQueued = false;
      const ids = [...dirty];
      dirty.clear();
      deps.save({ seq, tasks: [...tasks.values()] });
      deps.changed(ids);
    });
  }

  function log(t: Task, type: string, text = ""): void {
    t.events.push({ at: now(), type, text: text.slice(0, 500) });
    if (t.events.length > MAX_EVENTS) t.events.splice(0, t.events.length - MAX_EVENTS);
    touch(t);
  }

  const get = (id: string): Task | undefined => tasks.get(id);
  const rootOf = (t: Task): Task => tasks.get(t.rootId) ?? t;
  const family = (rootId: string): Task[] => [...tasks.values()].filter((t) => t.rootId === rootId);
  const workChildren = (root: Task): Task[] =>
    family(root.id).filter((t) => t.id !== root.id && !isQaRole(t.role));
  const qaTask = (root: Task, kind: QaKind): Task | undefined =>
    family(root.id).find((t) => t.role === qaRole(kind));
  const cur = (t: Task) => t.sessions.at(-1);
  const live = (t: Task): boolean => t.session !== "none" && t.session !== "closed";

  function setTimer(key: string, ms: number, fn: () => void): void {
    clearTimer(key);
    const h = setTimeout(() => {
      timers.delete(key);
      fn();
    }, ms);
    h.unref?.();
    timers.set(key, h);
  }
  function clearTimer(key: string): void {
    const h = timers.get(key);
    if (h) clearTimeout(h);
    timers.delete(key);
  }

  function move(t: Task, to: TaskStatus, reason?: string, waitingFor?: WaitReason): boolean {
    if (!canMove(t.status, to)) return false;
    const from = t.status;
    t.status = to;
    t.statusReason = reason;
    t.waitingFor = to === "waiting" ? waitingFor : undefined;
    if (to === "running" && !t.startedAt) t.startedAt = now();
    if (isFinished(to)) t.finishedAt = now();
    else delete t.finishedAt;
    if (from !== to) log(t, `status:${to}`, reason);
    else touch(t);
    if (from !== to || waitingFor) {
      const mine = t.role === "lead";
      if (to === "done" && mine) deps.notify(t, "done");
      else if (to === "failed" && mine) deps.notify(t, "failed");
      else if ((to === "waiting" && waitingFor !== "peer") || (to === "blocked" && mine)) {
        deps.notify(t, "needsUser");
      }
    }
    return true;
  }

  function newTask(input: Partial<Task> & Pick<Task, "id" | "role" | "title" | "goal" | "cwd" | "policy">, profile: AgentProfile): Task {
    const at = now();
    const t: Task = {
      rootId: input.id,
      doneCriteria: [],
      scope: [],
      materials: [],
      projectDir: input.cwd,
      workspace: "shared",
      dependsOn: [],
      relatedIds: [],
      profileId: profile.id,
      agent: profile.agent,
      ...(profile.model ? { model: profile.model } : {}),
      status: "queued",
      session: "none",
      sessions: [],
      questions: [],
      outbox: [],
      nudges: 0,
      qa: [],
      proposals: [],
      events: [],
      activeMs: 0,
      createdAt: at,
      updatedAt: at,
      ...input,
    };
    tasks.set(t.id, t);
    log(t, "created");
    return t;
  }

  // ── messages ──────────────────────────────────────────────────────────

  function post(t: Task, from: string, kind: TaskMessage["kind"], text: string): void {
    t.outbox.push({ id: deps.newId(), from, kind, text, at: now() });
    const sent = t.outbox.filter((m) => m.sentAt);
    // Keep what is still to be delivered; trim old history.
    if (sent.length > 60) {
      const drop = new Set(sent.slice(0, sent.length - 60).map((m) => m.id));
      t.outbox = t.outbox.filter((m) => !drop.has(m.id));
    }
    touch(t);
    void deliver(t);
  }

  function takePending(t: Task): string {
    const pending = t.outbox.filter((m) => !m.sentAt);
    for (const m of pending) m.sentAt = now();
    return pending
      .map((m) => (m.from === "user" ? `[User] ${m.text}` : m.text))
      .join("\n\n---\n\n");
  }

  const hasPending = (t: Task): boolean => t.outbox.some((m) => !m.sentAt);

  /** Send queued messages once the session can take them. Never types over a prompt. */
  async function deliver(t: Task): Promise<void> {
    if (!hasPending(t) || t.status === "paused" || t.status === "cancelled" || t.status === "queued") return;
    if (t.session === "working" || t.session === "attention" || t.session === "starting") return;
    if (t.session === "idle") {
      const s = cur(t);
      const text = takePending(t);
      if (s && deps.send(s.cardId, text)) {
        t.nudges = 0;
        markWorking(t);
        resumeAfterInput(t);
        // Pasted but not submitted (slow TUI): press Enter once more, then ask the user.
        t.session = "starting";
        setTimer(`start:${t.id}`, SUBMIT_CHECK_MS, () => {
          if (t.session !== "starting") return;
          deps.pressEnter(s.cardId);
          setTimer(`start:${t.id}`, SUBMIT_CHECK_MS, () => {
            if (t.session === "starting") onAttention(t, "submit");
          });
        });
        touch(t);
        return;
      }
      t.session = "closed";
      await openSession(t, text);
      return;
    }
    await openSession(t, takePending(t));
  }

  /** A message was accepted: the task is moving again. */
  function resumeAfterInput(t: Task): void {
    if (t.status === "running" || t.status === "checking") return;
    move(t, "running");
  }

  // ── sessions ──────────────────────────────────────────────────────────

  function startPrompt(t: Task): string {
    const settings = deps.settings();
    if (t.role === "lead") {
      const team =
        t.policy.delegation === "auto"
          ? settings.profiles.filter((p) => deps.usable?.(p) ?? true).map((p) => ({
              id: p.id,
              desc: [p.agent, p.model, p.runtime.kind === "ssh" ? "remote" : ""].filter(Boolean).join(", "),
            }))
          : [];
      return leadBrief(t, { team });
    }
    if (isQaRole(t.role)) return t.goal;
    const inputs = t.dependsOn
      .map(get)
      .filter((d): d is Task => Boolean(d?.report))
      .map((d) => ({
        title: d.title,
        summary: d.report!.summary,
        files: d.report!.changedFiles,
        ...(d.worktree ? { branch: d.worktree.branch } : {}),
      }));
    return workerBrief(t, { inputs, userText: get(t.rootId)?.goal });
  }

  async function openSession(t: Task, extra = ""): Promise<void> {
    const settings = deps.settings();
    const profile =
      settings.profiles.find((p) => p.id === t.profileId) ?? profileFor(settings, t.role, { agent: t.agent });
    const prev = cur(t);
    // Continue the same conversation when it exists: resuming is far cheaper than briefing again.
    const resume = prev?.sessionId && !prev.dead && prev.agent === t.agent ? prev.sessionId : "";
    const prompt = resume ? extra : [startPrompt(t), extra].filter(Boolean).join("\n\n---\n\n");
    const cardId = (prev && !prev.dead ? prev.cardId : "") || `task-${t.id}-${deps.newId().slice(0, 8)}`;
    if (!resume || !prev) {
      t.sessions.push({
        cardId,
        sessionId: "",
        agent: t.agent,
        ...(profile.configDir ? { configDir: profile.configDir } : {}),
        ...(t.model ? { model: t.model } : {}),
        ...(profile.runtime.kind === "ssh" ? { remote: true } : {}),
        startedAt: now(),
      });
    }
    byCard.set(cardId, t.id);
    t.session = "starting";
    if (prompt) {
      if (t.status !== "checking") move(t, "running");
      t.nudges = 0;
    }
    prepareLaunch(t, profile, resume, prompt, cardId);
    log(t, "session:open", profile.label);
    if (prompt) {
      setTimer(`start:${t.id}`, START_TIMEOUT_MS, () => {
        if (t.session === "starting") onAttention(t, "start");
      });
    }
    const r = await deps.open({
      taskId: t.id,
      rootId: t.rootId,
      cardId,
      title: t.title,
      cwd: t.cwd,
      agent: t.agent,
      sessionId: resume,
    });
    if ("error" in r) {
      clearTimer(`start:${t.id}`);
      t.session = "closed";
      launches.delete(cardId);
      log(t, "session:error", r.error);
      fail(t, r.error);
    }
  }

  function prepareLaunch(t: Task, profile: AgentProfile, resume: string, prompt: string, cardId: string): LaunchSpec {
    for (const [tok, id] of tokens) if (id === t.id) tokens.delete(tok);
    const token = deps.newId();
    tokens.set(token, t.id);
    const dir = deps.taskDir(t.id);
    const spec: LaunchSpec = {
      taskId: t.id,
      token,
      agent: t.agent,
      profile: { ...profile, ...(t.model ? { model: t.model } : {}) },
      cwd: t.cwd,
      sessionId: resume,
      prompt,
      permission: t.policy.permission,
      // Only reviewers write outside the project (their scripts and evidence).
      addDirs: isQaRole(t.role) ? [dir] : [],
      ...(isQaRole(t.role) ? { readOnlyDir: t.projectDir } : {}),
      env: { DRIFT_TASK_ID: t.id, DRIFT_TASK_DIR: dir },
    };
    launches.set(cardId, spec);
    return spec;
  }

  /** Called when a task's card opens its PTY (also when the board restores it). */
  function launchFor(cardId: string): LaunchSpec | null {
    const t = get(byCard.get(cardId) ?? "") ?? [...tasks.values()].find((x) => cur(x)?.cardId === cardId);
    if (!t) return null;
    byCard.set(cardId, t.id);
    const ready = launches.get(cardId);
    if (ready) {
      launches.delete(cardId);
      return ready;
    }
    // Board restore: reopen the conversation, send nothing.
    const settings = deps.settings();
    const profile =
      settings.profiles.find((p) => p.id === t.profileId) ?? profileFor(settings, t.role, { agent: t.agent });
    const spec = prepareLaunch(t, profile, cur(t)?.sessionId ?? "", "", cardId);
    launches.delete(cardId);
    t.session = "starting";
    touch(t);
    return spec;
  }

  function markWorking(t: Task): void {
    if (!t.workingSince) t.workingSince = now();
  }
  function markResting(t: Task): void {
    if (t.workingSince) t.activeMs += Math.max(0, now() - t.workingSince);
    delete t.workingSince;
  }

  function onAttention(t: Task, why: string): void {
    markResting(t);
    t.session = "attention";
    if (t.status === "running" || t.status === "delegated") {
      move(t, "waiting", `attention:${why}`, "approval");
    } else {
      log(t, "session:attention", why);
    }
  }

  function signal(cardId: string, s: SessionSignal): void {
    const t = get(byCard.get(cardId) ?? "");
    const session = t && cur(t);
    if (!t || !session || session.cardId !== cardId) return;
    if (s.type === "session-id") {
      if (s.id && session.sessionId !== s.id) {
        session.sessionId = s.id;
        touch(t);
      }
      return;
    }
    clearTimer(`start:${t.id}`);
    if (s.type === "working") {
      clearTimer(`turn:${t.id}`);
      if (t.session === "working") return;
      t.session = "working";
      markWorking(t);
      const wasPrompt = t.status === "waiting" && t.waitingFor === "approval";
      // The user picked the session up by hand: follow what actually happens.
      const byHand = ["delegated", "paused", "blocked", "failed", "waiting"].includes(t.status);
      if (wasPrompt || byHand) move(t, "running");
      else touch(t);
      return;
    }
    if (s.type === "attention") {
      if (t.session !== "attention") onAttention(t, s.text || "prompt");
      return;
    }
    if (s.type === "idle") {
      markResting(t);
      if (t.session === "idle") return;
      const fresh = t.session === "starting";
      t.session = "idle";
      touch(t);
      if (hasPending(t)) {
        void deliver(t);
        return;
      }
      // A CLI reports idle once while starting up, before it reads the prompt.
      if (fresh) {
        if (t.status === "running") {
          setTimer(`start:${t.id}`, START_TIMEOUT_MS, () => {
            if (t.session === "idle" && t.status === "running") onAttention(t, "start");
          });
        }
        return;
      }
      setTimer(`turn:${t.id}`, TURN_END_MS, () => void turnEnded(t));
      return;
    }
    // closed
    clearTimer(`turn:${t.id}`);
    if (t.session === "closed") return;
    markResting(t);
    t.session = "closed";
    log(t, "session:closed");
    if (isQaRole(t.role) && !isSettled(t.status)) {
      reviewerFailed(t, "session_closed");
      return;
    }
    if (t.status === "running" || (t.status === "waiting" && t.waitingFor === "approval")) {
      move(t, "paused", "session_closed");
    }
  }

  async function turnEnded(t: Task): Promise<void> {
    if (t.session !== "idle") return;
    if (hasPending(t)) return deliver(t);
    if (t.status === "done" && t.role === "lead") return checkStale(t);
    if (t.status !== "running") return;
    const open = t.questions.filter((q) => !q.answer);
    if (open.some((q) => q.to === "user")) {
      move(t, "waiting", open.find((q) => q.to === "user")!.text, "question");
      return;
    }
    if (open.length) {
      move(t, "waiting", open[0]!.text, "peer");
      return;
    }
    if (t.role === "lead" && workChildren(t).some((c) => !isSettled(c.status))) {
      move(t, "delegated");
      return;
    }
    if (t.nudges < 1) {
      t.outbox.push({ id: deps.newId(), from: "drift", kind: "nudge", text: NUDGE_TEXT, at: now() });
      log(t, "nudge");
      await deliver(t);
      t.nudges = 1; // deliver() clears it for real messages
      return;
    }
    if (isQaRole(t.role)) reviewerFailed(t, "no_report");
    else move(t, "blocked", "no_report");
    settled(t);
  }

  /** The user kept working in a finished session: the QA verdict may no longer hold. */
  async function checkStale(root: Task): Promise<void> {
    const last = root.qa.at(-1);
    if (!last?.fingerprint || root.qaStale) return;
    const fp = fingerprintOf(await deps.snapshot(root.projectDir));
    if (fp !== last.fingerprint && root.status === "done") {
      root.qaStale = true;
      log(root, "qa:stale");
    }
  }

  function fail(t: Task, reason: string): void {
    if (isQaRole(t.role)) {
      reviewerFailed(t, reason);
      return;
    }
    move(t, "failed", reason);
    settled(t);
  }

  // ── scheduling ────────────────────────────────────────────────────────

  async function tick(): Promise<void> {
    if (ticking) {
      tickAgain = true;
      return;
    }
    ticking = true;
    try {
      do {
        tickAgain = false;
        const all = [...tasks.values()];
        const usable = all.filter((t) => {
          if (t.status !== "queued" || t.id === t.rootId) return true;
          const root = rootOf(t);
          return root.status !== "paused" && root.status !== "cancelled";
        });
        const d = decideStarts(usable, deps.settings().maxParallel);
        for (const b of d.blocked) {
          const t = get(b.id)!;
          move(t, "blocked", `dependency:${b.by}`);
          settled(t);
          tickAgain = true;
        }
        for (const t of all) {
          const why = t.status === "queued" ? d.held[t.id] : undefined;
          if (t.status === "queued" && t.statusReason !== why) {
            t.statusReason = why;
            touch(t);
          }
        }
        for (const id of d.start) await start(get(id)!);
      } while (tickAgain);
    } finally {
      ticking = false;
    }
  }

  async function start(t: Task): Promise<void> {
    if (t.status !== "queued") return;
    if (t.workspace === "worktree" && !t.worktree) {
      const branch = `drift/${t.id.toLowerCase().replace(/[^\w-]+/g, "-")}-${deps.newId().slice(0, 4)}`;
      const r = await deps.addWorktree(t.projectDir, branch);
      if (t.status !== "queued") return;
      if ("error" in r) {
        fail(t, `worktree: ${r.error}`);
        return;
      }
      t.worktree = { path: r.path, branch };
      t.cwd = r.path;
      if (t.role === "lead") t.projectDir = r.path;
    }
    if (t.role === "lead" && !t.baseline) {
      try {
        t.baseline = await deps.snapshot(t.projectDir);
      } catch (err) {
        log(t, "snapshot:error", String(err));
      }
      if (t.status !== "queued") return;
    }
    await openSession(t, takePending(t));
  }

  /** A child reached an end state: wake the lead once, when all of them have. */
  function settled(t: Task): void {
    void tick();
    if (isQaRole(t.role) || t.role === "lead" || !t.parentId) return;
    const lead = get(t.parentId);
    if (!lead || isFinished(lead.status)) return;
    const children = workChildren(lead);
    if (children.some((c) => !isSettled(c.status))) return;
    const news = children.filter((c) => !c.events.some((e) => e.type === "result:sent" && e.at >= (c.finishedAt ?? c.updatedAt)));
    if (!news.length || !news.some((c) => c.id === t.id)) return;
    for (const c of news) c.events.push({ at: now(), type: "result:sent", text: "" });
    if (news.every((c) => c.status === "cancelled")) {
      post(lead, "drift", "result", "[Drift] The user cancelled the subtasks. Continue without them and finish with task_report.");
      return;
    }
    post(lead, "drift", "result", childrenResultText(news));
  }

  // ── QA gate ───────────────────────────────────────────────────────────

  async function runGate(root: Task, force?: "recheck"): Promise<void> {
    const run = (gates.get(root.id) ?? 0) + 1;
    gates.set(root.id, run);
    const stale = (): boolean => gates.get(root.id) !== run || root.status !== "checking";
    if (!move(root, "checking", "verify")) return;
    delete root.qaStale;
    const prev = root.qa.at(-1);
    let files: string[];
    let lines: number | undefined;
    let snap: TreeSnapshot;
    let verify: LocalVerify = { status: "skipped", summary: "" };
    try {
      snap = await deps.snapshot(root.projectDir);
      const base = root.baseline ?? snap;
      files = await deps.changedFiles(root.projectDir, base, snap);
      lines = await deps.changedLines(root.projectDir, base, files);
      if (stale()) return;
      const first = planQa({ policy: root.policy.qa === "off" ? "auto" : root.policy.qa, files });
      // Free of tokens, so it runs whenever code changed — even with QA off.
      if (first.kinds.includes("func")) verify = await deps.verify(root.projectDir);
    } catch (err) {
      if (!stale()) move(root, "waiting", `gate: ${err instanceof Error ? err.message : String(err)}`, "decision");
      return;
    }
    if (stale()) return;
    const plan = planQa({ policy: root.policy.qa, files, lines, verify: verify.status });
    const recheck = prev?.verdict && prev.verdict !== "skipped" && prev.kinds.length > 0;
    let kinds = plan.kinds;
    let carried: QaKind[] = [];
    let roundFiles = files;
    if (recheck && root.policy.qa !== "off") {
      const before = prev!.fingerprint ? snapshots.get(root.id) : undefined;
      // The tree itself is not kept across a restart; its fingerprint is.
      roundFiles =
        prev!.fingerprint === fingerprintOf(snap) ? [] : before ? await deps.changedFiles(root.projectDir, before, snap) : files;
      if (stale()) return;
      ({ kinds, carried } = planRecheck(prev!, roundFiles, root.policy.qa));
      if (force === "recheck" && !kinds.length) kinds = prev!.kinds;
      carried = carried.filter((k) => !kinds.includes(k));
    }
    const round: QaRound = {
      n: root.qa.length + 1,
      kinds,
      carried,
      reason: recheck ? "recheck" : plan.reason,
      files: roundFiles,
      verify,
      results: Object.fromEntries(carried.flatMap((k) => (prev?.results[k] ? [[k, prev.results[k]!]] : []))),
      startedAt: now(),
      fingerprint: fingerprintOf(snap),
    };
    snapshots.set(root.id, snap);
    root.qa.push(round);
    if (!kinds.length) {
      round.finishedAt = now();
      if (carried.length) round.verdict = "pass";
      else round.verdict = "skipped";
      log(root, "qa:skipped", round.reason);
      // QA switched off does not hide failing project checks.
      if (verify.status === "failed" || verify.status === "error") {
        move(root, "waiting", "verify_failed", "decision");
      } else move(root, "done");
      settledRoot(root);
      return;
    }
    root.statusReason = "qa";
    log(root, "qa:start", kinds.join("+"));
    for (const k of kinds) await startReviewer(root, k, round, prev);
    void tick();
  }

  /** Tree each root's last QA round looked at (rebuilt after a restart by re-running the gate). */
  const snapshots = new Map<string, TreeSnapshot>();

  async function startReviewer(root: Task, kind: QaKind, round: QaRound, prev?: QaRound): Promise<void> {
    const old = qaTask(root, kind);
    if (old && cur(old)?.sessionId && !cur(old)!.dead) {
      old.report = undefined;
      delete old.finishedAt;
      old.status = "running";
      old.statusReason = undefined;
      post(old, "drift", "instruction", recheckText(round, root.report!, prev?.results[kind]));
      return;
    }
    const settings = deps.settings();
    const role = qaRole(kind);
    const profile = profileFor(settings, role);
    const id = old?.id ?? `${root.id}.${kind === "func" ? "Q1" : "Q2"}`;
    const dir = deps.taskDir(id);
    const goal = qaBrief(id, {
      kind,
      goal: root.goal,
      doneCriteria: root.doneCriteria,
      report: root.report!,
      files: round.files,
      verify: round.verify,
      evidenceDir: dir,
      port: await deps.freePort(),
      web: true,
    });
    if (old) {
      Object.assign(old, { goal, status: "queued", statusReason: undefined, report: undefined, nudges: 0, policy: root.policy });
      delete old.finishedAt;
      log(old, "status:queued");
      return;
    }
    newTask(
      {
        id,
        rootId: root.id,
        parentId: root.id,
        role,
        title: kind === "func" ? "기능 QA" : "화면 QA",
        goal,
        cwd: root.projectDir,
        policy: root.policy,
      },
      profile
    );
  }

  function reviewerFailed(t: Task, reason: string): void {
    const root = rootOf(t);
    const round = root.qa.at(-1);
    move(t, "failed", reason);
    const kind = t.role === "qa-func" ? "func" : "ui";
    if (round && !round.verdict && !round.results[kind]) {
      round.results[kind] = {
        verdict: "error",
        summary: reason,
        cases: [],
        defects: [],
        unverified: [],
        evidence: evidenceOf(t),
        at: now(),
      };
      touch(root);
    }
    void finishRound(root);
  }

  const evidence = new Map<string, string[]>();
  const evidenceOf = (t: Task): string[] => evidence.get(t.id) ?? [];

  async function finishRound(root: Task): Promise<void> {
    const round = root.qa.at(-1);
    if (!round || round.verdict || root.status !== "checking") return;
    if (round.kinds.some((k) => !round.results[k])) return;
    const run = gates.get(root.id);
    let verdict: QaVerdict = aggregateQa(round);
    try {
      const snap = await deps.snapshot(root.projectDir);
      if (gates.get(root.id) !== run || root.status !== "checking" || round.verdict) return;
      const before = snapshots.get(root.id);
      // New untracked files are leftovers of running things; edits to files that
      // were part of the reviewed state are not.
      const edited =
        before &&
        (await deps.changedFiles(root.projectDir, before, snap)).filter(
          (f) => f in before.files || snap.head !== before.head || snap.files[f] === "gone"
        );
      if (root.status !== "checking" || round.verdict) return;
      if (edited?.length) {
        if (verdict === "pass") verdict = "unverified";
        root.qaStale = true;
        log(root, "qa:moved", edited.slice(0, 10).join(", "));
      }
    } catch {
      /* the verdict stands; only the staleness check is missing */
    }
    round.verdict = verdict;
    round.finishedAt = now();
    log(root, `qa:${verdict}`);
    void tick();
    if (verdict === "pass") {
      move(root, "done");
      settledRoot(root);
      return;
    }
    if (verdict !== "fail") {
      move(root, "waiting", root.qaStale ? "qa_moved" : `qa_${verdict}`, "decision");
      return;
    }
    const fails = root.qa.filter((r) => r.verdict === "fail");
    const before = fails.at(-2);
    if (before && sameDefects(before, round)) {
      move(root, "waiting", "qa_same", "decision");
    } else if (!root.policy.autoFix) {
      move(root, "waiting", "qa_fail", "decision");
    } else if (fails.length > root.policy.maxFixRounds) {
      move(root, "waiting", "qa_limit", "decision");
    } else {
      sendDefects(root, round);
    }
  }

  function sendDefects(root: Task, round: QaRound): void {
    move(root, "running", "fixing");
    post(root, "drift", "defects", defectsText(round));
  }

  function settledRoot(root: Task): void {
    void tick();
    // Bound the store: forget the oldest finished tasks past the limit.
    const old = [...tasks.values()]
      .filter((t) => t.id === t.rootId && t.archived && isFinished(t.status) && t.id !== root.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(MAX_FINISHED_ROOTS);
    for (const r of old) for (const t of family(r.id)) tasks.delete(t.id);
  }

  // ── tools called by AIs ───────────────────────────────────────────────

  function taskByToken(token: string): Task | undefined {
    return get(tokens.get(token) ?? "");
  }

  function aiMessages(rootId: string): number {
    return family(rootId).reduce(
      (n, t) => n + t.outbox.filter((m) => m.from !== "drift" && m.from !== "user").length,
      0
    );
  }

  function peer(t: Task, to: string): Task | undefined {
    if (to === "lead") return t.role === "lead" ? undefined : rootOf(t);
    const p = get(to);
    return p && p.rootId === t.rootId && p.id !== t.id ? p : undefined;
  }

  async function callTool(token: string, name: string, args: unknown): Promise<{ text: string } | { error: string }> {
    const t = taskByToken(token);
    if (!t) return { error: "This session is no longer attached to a Drift task." };
    const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
    if (t.status === "cancelled") return { error: "The user cancelled this task. Stop working on it." };
    if (name === "task_get") return { text: isQaRole(t.role) ? t.goal : startPrompt(t) };
    // A call proves the session is alive, whatever its last signal was.
    if (t.session !== "working") signal(cur(t)?.cardId ?? "", { type: "working" });

    if (name === "task_delegate") {
      if (t.role !== "lead") return { error: "Only the lead can delegate." };
      if (t.policy.delegation === "off") return { error: "Delegation is off for this task. Do it yourself." };
      if (t.status !== "running") return { error: `Cannot delegate now (task is ${t.status}).` };
      const parsed = parseDelegation(a.tasks, workChildren(t));
      if ("error" in parsed) return parsed;
      const settings = deps.settings();
      const bad = parsed.items.find((i) => i.profileId && !settings.profiles.some((p) => p.id === i.profileId));
      if (bad) return { error: `Unknown profile "${bad.profileId}". Use one of: ${settings.profiles.map((p) => p.id).join(", ")}` };
      const ids = new Map<string, string>();
      let n = workChildren(t).length;
      for (const it of parsed.items) ids.set(it.key, `${t.id}.${++n}`);
      for (const it of parsed.items) {
        newTask(
          {
            id: ids.get(it.key)!,
            rootId: t.id,
            parentId: t.id,
            role: it.role,
            title: it.title,
            goal: it.goal,
            doneCriteria: it.doneCriteria,
            scope: it.scope,
            materials: it.materials,
            workspace: it.workspace,
            dependsOn: it.dependsOn.map((d) => ids.get(d) ?? d),
            cwd: t.projectDir,
            policy: t.policy,
          },
          profileFor(settings, it.role, { profileId: it.profileId, agent: it.agent })
        );
      }
      log(t, "delegated", [...ids.values()].join(", "));
      void tick();
      const made = parsed.items.map((it) => `${ids.get(it.key)} ${it.title}`).join("; ");
      return { text: `Created: ${made}. End your turn now; Drift wakes you once with all results.` };
    }

    if (name === "task_report") {
      if (isQaRole(t.role)) return { error: "Reviewers finish with qa_report." };
      if (t.status === "checking") return { text: "Already recorded; Drift is checking it. End your turn." };
      if (t.status !== "running" && t.status !== "waiting") return { error: `Cannot report now (task is ${t.status}).` };
      const r = parseReport(a, now());
      if ("error" in r) return r;
      return acceptReport(t, r);
    }

    if (name === "qa_report") {
      if (!isQaRole(t.role)) return { error: "Only a reviewer can call qa_report." };
      const root = rootOf(t);
      const round = root.qa.at(-1);
      const kind: QaKind = t.role === "qa-func" ? "func" : "ui";
      if (!round || round.verdict || !round.kinds.includes(kind) || root.status !== "checking") {
        return { error: "This review round is closed. End your turn." };
      }
      const r = parseQaReport(a, now());
      if ("error" in r) return r;
      r.evidence = [...new Set([...r.evidence, ...evidenceOf(t)])];
      round.results[kind] = r;
      move(t, "done");
      log(root, `qa:${kind}:${r.verdict}`, r.summary);
      void finishRound(root);
      return {
        text:
          r.adjusted === "no_executed_case"
            ? "Recorded as unverified: no executed case was reported. End your turn."
            : "Recorded. End your turn.",
      };
    }

    if (name === "task_ask" || name === "task_message") {
      const text = cleanText(a.text, 4000);
      if (!text) return { error: "text is required" };
      const to = cleanText(a.to, 60) || "lead";
      const ask = name === "task_ask";
      if (to === "user") {
        if (!ask) return { error: 'Use task_ask for the user, or put it in your report.' };
        t.questions.push({ id: deps.newId(), from: t.id, to: "user", text, at: now() });
        move(t, "waiting", text, "question");
        return { text: "The user was asked. End your turn; the answer arrives as a message." };
      }
      if (isQaRole(t.role)) return { error: 'Reviewers stay independent: ask only to:"user", or report it.' };
      const p = peer(t, to);
      if (!p || isQaRole(p.role)) {
        const names = family(t.rootId).filter((x) => x.id !== t.id && !isQaRole(x.role)).map((x) => `${x.id} ${x.title}`);
        return { error: `Unknown task "${to}". Here: ${names.join("; ") || "none"}` };
      }
      if (p.status === "cancelled") return { error: `${p.id} was cancelled.` };
      if (aiMessages(t.rootId) >= MAX_AI_MESSAGES) {
        return { error: "Message limit for this task reached. Decide yourself, or ask the user." };
      }
      if (ask) t.questions.push({ id: deps.newId(), from: t.id, to: p.id, text, at: now() });
      // Any message back answers what the other side asked.
      for (const q of p.questions) {
        if (q.to === t.id && !q.answer) {
          q.answer = text;
          q.answeredAt = now();
        }
      }
      log(t, ask ? "asked" : "messaged", `${p.id}: ${text}`);
      const head = ask
        ? `[Drift] Question from ${t.id} "${t.title}":`
        : `[Drift] Message from ${t.id} "${t.title}":`;
      const foot = ask ? `\n\nReply with task_message to:"${t.id}".` : "";
      // The lead asking a finished subtask for more reopens it (its context is still there).
      if (isFinished(p.status) || p.status === "blocked") reopen(p);
      post(p, t.id, ask ? "question" : "answer", `${head}\n${text}${foot}`);
      return { text: ask ? "Sent. End your turn; the reply arrives as a message." : "Sent." };
    }

    if (name === "task_propose") {
      const title = cleanText(a.title, 120);
      if (!title) return { error: "title is required" };
      const root = rootOf(t);
      if (root.proposals.length >= 10) return { error: "Enough proposals for this task." };
      root.proposals.push({ id: deps.newId(), title, reason: cleanText(a.reason, 600), at: now() });
      log(root, "proposal", title);
      return { text: "Noted for the user. Do not work on it." };
    }
    return { error: `Unknown tool ${name}` };
  }

  async function acceptReport(t: Task, r: TaskReport): Promise<{ text: string } | { error: string }> {
    if (t.role === "lead" && r.outcome === "done") {
      const open = workChildren(t).filter((c) => !isSettled(c.status));
      if (open.length) {
        return { error: `Subtasks are still open: ${open.map((c) => c.id).join(", ")}. End your turn; their results will arrive.` };
      }
    }
    t.report = r;
    for (const q of t.questions) if (!q.answer) q.answer = "-";
    log(t, "reported", r.summary);
    if (r.outcome !== "done") {
      move(t, r.outcome, r.summary);
      settled(t);
      return { text: "Recorded. End your turn." };
    }
    if (t.role === "lead") {
      void runGate(t);
      return { text: "Recorded. Drift now checks the change. End your turn; if QA finds defects you will get them." };
    }
    // The files a child really left behind matter more than its list, but only
    // the root can be measured: children share the folder.
    move(t, "done");
    settled(t);
    return { text: "Recorded. End your turn." };
  }

  const costSeen = new Map<string, number>();
  /** The CLI's own running cost; it starts from zero again when resumed. */
  function noteCost(cardId: string, usd: number): void {
    const t = get(byCard.get(cardId) ?? "");
    const s = t && cur(t);
    if (!t || !s || s.cardId !== cardId) return;
    const prev = costSeen.get(cardId) ?? 0;
    const step = usd >= prev ? usd - prev : usd;
    costSeen.set(cardId, usd);
    if (step <= 0) return;
    s.costUsd = (s.costUsd ?? 0) + step;
    touch(t);
  }

  function addEvidence(token: string, file: string): void {
    const t = taskByToken(token);
    if (!t) return;
    const list = evidence.get(t.id) ?? [];
    if (!evidence.has(t.id)) evidence.set(t.id, list);
    list.push(file);
  }

  // ── user actions ──────────────────────────────────────────────────────

  function create(input: CreateInput): Result<{ id: string }> {
    const goal = cleanText(input.goal, 20_000);
    if (!goal) return { error: "empty_goal" };
    const settings = deps.settings();
    const policy = normalizePolicy(input.policy, settings.policy);
    const profile = profileFor(settings, "lead", { profileId: input.profileId });
    const t = newTask(
      {
        id: `T${++seq}`,
        role: "lead",
        title: cleanText(input.title, 80) || titleFromGoal(goal),
        goal,
        doneCriteria: input.doneCriteria ?? [],
        cwd: input.cwd,
        policy,
        relatedIds: (input.relatedIds ?? []).filter((id) => tasks.has(id)),
        ...(input.worktree ? { workspace: "worktree" as const } : {}),
        ...(input.origin ? { origin: input.origin } : {}),
      },
      profile
    );
    void tick();
    return { ok: true, id: t.id };
  }

  /** Extra instruction, or an answer to an open question. */
  function instruct(id: string, raw: string): Result {
    const t = get(id);
    const text = cleanText(raw, 20_000);
    if (!t) return { error: "not_found" };
    if (!text) return { error: "empty" };
    for (const q of t.questions) {
      if (q.to === "user" && !q.answer) {
        q.answer = text;
        q.answeredAt = now();
      }
    }
    log(t, "user", text);
    if (t.status === "cancelled") move(t, "running");
    if (t.status === "checking" && t.role === "lead") {
      // The result is changing under the reviewers: stop paying for this round.
      stopReview(t);
      move(t, "running");
    }
    if (t.status === "paused") move(t, "running");
    if (isFinished(t.status) || t.status === "blocked") reopen(t);
    post(t, "user", "instruction", text);
    return { ok: true };
  }

  function reopen(t: Task): void {
    if (t.status === "blocked" || isFinished(t.status)) {
      t.report = undefined;
      move(t, "running");
      t.nudges = 0;
    }
  }

  function stopReview(root: Task): void {
    gates.set(root.id, (gates.get(root.id) ?? 0) + 1);
    for (const q of family(root.id).filter((x) => isQaRole(x.role) && !isSettled(x.status))) {
      const s = cur(q);
      if (q.status === "running" || q.status === "waiting") if (s && live(q)) deps.interrupt(s.cardId);
      q.status = "cancelled";
      q.finishedAt = now();
      log(q, "status:cancelled");
    }
    const round = root.qa.at(-1);
    if (round && !round.verdict) {
      round.verdict = "unverified";
      round.finishedAt = now();
    }
  }

  function pause(id: string): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    const targets = t.role === "lead" ? family(t.id) : [t];
    const round = t.role === "lead" ? t.qa.at(-1) : undefined;
    if (round && !round.verdict) {
      round.verdict = "unverified";
      round.finishedAt = now();
    }
    for (const x of targets) {
      if (isSettled(x.status) || x.status === "paused") continue;
      if (x.id !== t.id && x.status === "queued") continue; // held by the paused root
      const s = cur(x);
      if (s && (x.session === "working" || x.session === "starting")) deps.interrupt(s.cardId);
      markResting(x);
      if (live(x)) x.session = "idle";
      clearTimer(`start:${x.id}`);
      clearTimer(`turn:${x.id}`);
      const was = x.status;
      if (move(x, "paused", "user")) x.events.push({ at: now(), type: "paused:from", text: was });
    }
    if (t.role === "lead") gates.set(t.id, (gates.get(t.id) ?? 0) + 1);
    return { ok: true };
  }

  const pausedFrom = (t: Task): string =>
    [...t.events].reverse().find((e) => e.type === "paused:from")?.text ?? "running";

  function resume(id: string): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    if (t.status !== "paused") return { error: "not_paused" };
    const targets = t.role === "lead" ? [t, ...family(t.id).filter((x) => x.id !== t.id && x.status === "paused")] : [t];
    for (const x of targets) {
      const from = pausedFrom(x);
      if (from === "checking" && x.report) {
        void runGate(x);
        continue;
      }
      if (isQaRole(x.role)) {
        // The gate decides which reviewers run again.
        x.status = "cancelled";
        log(x, "status:cancelled");
        continue;
      }
      if (from === "queued" || !x.sessions.length) {
        move(x, "queued");
        continue;
      }
      if (from === "delegated" && workChildren(x).some((c) => !isSettled(c.status))) {
        move(x, "delegated");
        continue;
      }
      move(x, "running");
      if (!hasPending(x)) {
        post(x, "drift", "note", "[Drift] The user resumed this task. Check where you left off and continue.");
      } else void deliver(x);
    }
    void tick();
    return { ok: true };
  }

  function cancel(id: string): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    const targets = t.role === "lead" ? family(t.id) : [t];
    for (const x of targets) {
      if (isFinished(x.status)) continue;
      const s = cur(x);
      if (s && (x.session === "working" || x.session === "attention" || x.session === "starting")) {
        deps.interrupt(s.cardId);
      }
      markResting(x);
      if (live(x)) x.session = "idle";
      clearTimer(`start:${x.id}`);
      clearTimer(`turn:${x.id}`);
      for (const m of x.outbox) if (!m.sentAt) m.sentAt = now();
      if (isQaRole(x.role) && x.id === t.id) {
        reviewerFailed(x, "cancelled");
        continue;
      }
      move(x, "cancelled", "user");
    }
    if (t.role === "lead") gates.set(t.id, (gates.get(t.id) ?? 0) + 1);
    settled(t);
    return { ok: true };
  }

  /** Start although another task is working in the same folder. */
  function startNow(id: string): Result {
    const t = get(id);
    if (!t || t.status !== "queued") return { error: "not_queued" };
    t.force = true;
    void tick();
    return { ok: true };
  }

  /** Try again after a failure, keeping the conversation when there is one. */
  function retry(id: string): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    if (isQaRole(t.role)) return recheck(t.rootId);
    if (!["failed", "blocked", "cancelled"].includes(t.status)) return { error: "not_failed" };
    const parent = t.parentId ? get(t.parentId) : undefined;
    if (parent && isFinished(parent.status)) return { error: "parent_finished" };
    t.report = undefined;
    t.nudges = 0;
    log(t, "retry");
    if (cur(t)?.sessionId) {
      move(t, "running");
      post(t, "drift", "note", "[Drift] The user asked you to try this task again. Look at why it stopped, then finish it and report.");
    } else {
      if (t.sessions.length) t.sessions = t.sessions.filter((s) => s.sessionId);
      move(t, "queued");
      void tick();
    }
    // Subtasks that only failed because this one did get another chance too.
    for (const c of family(t.rootId)) {
      if (c.status === "blocked" && c.statusReason === `dependency:${t.id}`) move(c, "queued");
    }
    return { ok: true };
  }

  function recheck(id: string): Result {
    const root = get(id);
    if (!root || root.role !== "lead") return { error: "not_found" };
    if (!root.report) return { error: "no_report" };
    if (root.status !== "waiting" && root.status !== "done") return { error: "busy" };
    for (const k of ["func", "ui"] as const) {
      const q = qaTask(root, k);
      // A reviewer that broke down starts over; one that finished keeps its context.
      if (q && q.status === "failed") for (const s of q.sessions) s.dead = true;
    }
    if (root.policy.qa === "off") root.policy = { ...root.policy, qa: "always" };
    if (root.qa.at(-1)?.verdict === "skipped") root.policy = { ...root.policy, qa: "always" };
    void runGate(root, "recheck");
    return { ok: true };
  }

  function requestFix(id: string): Result {
    const root = get(id);
    const round = root?.qa.at(-1);
    if (!root || !round) return { error: "not_found" };
    if (root.status !== "waiting" || round.verdict !== "fail") return { error: "nothing_to_fix" };
    sendDefects(root, round);
    return { ok: true };
  }

  /** The user takes the result as it is. The QA verdict stays what it was. */
  function accept(id: string): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    if (!(t.status === "waiting" && t.waitingFor === "decision") && t.status !== "blocked") {
      return { error: "nothing_to_accept" };
    }
    log(t, "accepted");
    move(t, "done", "accepted");
    settled(t);
    if (t.role === "lead") settledRoot(t);
    return { ok: true };
  }

  function archive(id: string, on: boolean): Result {
    const root = get(id);
    if (!root || root.role !== "lead") return { error: "not_found" };
    if (on && !isFinished(root.status)) return { error: "not_finished" };
    root.archived = on;
    touch(root);
    return { ok: true };
  }

  function takeProposal(id: string, proposalId: string): Result<{ id: string }> {
    const root = get(id);
    const p = root?.proposals.find((x) => x.id === proposalId);
    if (!root || !p || p.taken) return { error: "not_found" };
    const r = create({
      goal: p.reason ? `${p.title}\n\n${p.reason}` : p.title,
      cwd: root.projectDir,
      policy: root.policy,
      relatedIds: [root.id],
    });
    if ("ok" in r) {
      p.taken = true;
      root.relatedIds.push(r.id);
      touch(root);
    }
    return r;
  }

  function markShared(id: string, shared: NonNullable<TaskOrigin["shared"]>): Result {
    const root = get(id);
    if (!root?.origin) return { error: "not_found" };
    root.origin.shared = shared;
    log(root, "shared", shared.channel);
    return { ok: true };
  }

  /** Reopen a task's session card without telling the AI anything. */
  async function showSession(id: string): Promise<Result<{ cardId: string }>> {
    const t = get(id);
    const s = t && cur(t);
    if (!t || !s) return { error: "no_session" };
    if (live(t)) return { ok: true, cardId: s.cardId };
    byCard.set(s.cardId, t.id);
    const r = await deps.open({
      taskId: t.id,
      rootId: t.rootId,
      cardId: s.cardId,
      title: t.title,
      cwd: t.cwd,
      agent: t.agent,
      sessionId: s.sessionId,
    });
    return "error" in r ? r : { ok: true, cardId: s.cardId };
  }

  // ── startup ───────────────────────────────────────────────────────────
  // Nothing continues by itself after a restart: that would spend tokens the
  // user did not ask for. Active work becomes "paused" with one-click resume.
  for (const t of tasks.values()) {
    if (t.session !== "none") t.session = "closed";
    if (t.workingSince) {
      t.activeMs += Math.max(0, t.updatedAt - t.workingSince);
      delete t.workingSince;
    }
    for (const s of t.sessions) byCard.set(s.cardId, t.id);
    const active =
      ["queued", "running", "delegated", "checking"].includes(t.status) ||
      (t.status === "waiting" && (t.waitingFor === "approval" || t.waitingFor === "peer"));
    if (!active) continue;
    if (t.role !== "lead" && t.status === "queued") continue;
    const was = t.status;
    t.status = "paused";
    t.statusReason = "restart";
    delete t.waitingFor;
    t.events.push({ at: now(), type: "status:paused", text: "restart" }, { at: now(), type: "paused:from", text: was });
    const round = t.role === "lead" ? t.qa.at(-1) : undefined;
    if (round && !round.verdict) {
      round.verdict = "unverified";
      round.finishedAt = now();
    }
  }

  return {
    list: (): Task[] => [...tasks.values()],
    get,
    family,
    create,
    instruct,
    pause,
    resume,
    cancel,
    retry,
    startNow,
    recheck,
    requestFix,
    accept,
    archive,
    takeProposal,
    markShared,
    showSession,
    signal,
    launchFor,
    taskByToken,
    taskByCard: (cardId: string): Task | undefined => get(byCard.get(cardId) ?? ""),
    callTool,
    addEvidence,
    noteCost,
    tick,
    dispose(): void {
      for (const h of timers.values()) clearTimeout(h);
      timers.clear();
      deps.save({ seq, tasks: [...tasks.values()] });
    },
  };
}

export type TaskEngine = ReturnType<typeof createTaskEngine>;
