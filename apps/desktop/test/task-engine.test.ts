import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTaskEngine, type EngineState, type LaunchSpec, type OpenRequest } from "../electron/tasks/engine";
import { world } from "./helpers/engine-world";
import { eventText } from "../src/renderer/tasks-format";
import { settledWell } from "../src/shared/issues";
import { waitOf } from "../src/shared/task-waits";
import { connectAccount, setDefaultAccount, setSwitch } from "../src/shared/account-policy";
import { accountKey, homeOf, normalizeSettings, type Task, type LocalVerify, type TreeSnapshot, type TurnError } from "../src/shared/task-core";

describe("a task that has to wait", () => {
  it("names the task in its folder and offers a worktree only where one can be made", async () => {
    const plain = world();
    const a = await plain.start("first");
    const b = await plain.start("second");
    expect(plain.t(b)).toMatchObject({ status: "queued", statusReason: "files", heldBy: [a] });
    expect(waitOf(plain.t(b), [plain.t(a), plain.t(b)])).toMatchObject({ why: "folder", how: ["start"] });
    const h = world({ split: true });
    const c = await h.start("first");
    const d = await h.start("second");
    expect(waitOf(h.t(d), [h.t(c), h.t(d)])!.how).toEqual(["worktree", "start"]);
    expect(await h.e.startNow(d, "worktree")).toMatchObject({ ok: true });
    await h.settle();
    expect(h.t(d)).toMatchObject({ status: "running" });
    expect(h.t(d).worktree!.path).toContain("/wt/");
    expect(h.t(d).cwd).not.toBe(h.t(c).cwd);
    expect(homeOf(h.t(d))).toBe("/p");
    expect(h.t(d).events.some((e) => e.type === "start:worktree" && e.text === c)).toBe(true);
  });
  it("lifts only the limit that was named", async () => {
    const h = world({ settings: { maxParallel: 1 } });
    const a = await h.start("first");
    const b = await h.start("second", { cwd: "/q" });
    await h.settle(5);
    const c = await h.start("third", { cwd: "/r" });
    expect(h.t(c)).toMatchObject({ statusReason: "slots" });
    const all = (): Task[] => [a, b, c].map(h.t);
    expect(waitOf(h.t(b), all())!.how).toEqual(["over"]);
    expect(waitOf(h.t(c), all())!.how).toEqual(["first", "over"]);
    // Sharing a folder is not what this one waits for.
    expect(await h.e.startNow(c, "start")).toHaveProperty("error");
    expect(h.t(c).status).toBe("queued");
    await h.e.startNow(c, "first");
    await h.settle();
    expect(h.t(c).status).toBe("queued");
    await h.work(a);
    await h.report(a);
    await h.endTurn(a);
    expect([h.t(b).status, h.t(c).status]).toEqual(["queued", "running"]);
    await h.e.startNow(b, "over");
    await h.settle();
    expect(h.t(b).status).toBe("running");
  });
});

describe("a task that stands for an issue of another service", () => {
  const ext = { uid: "github:github.com:1", service: "github" as const, site: "https://github.com", id: "1", at: "o/r#1", key: "o/r#1", url: "https://github.com/o/r/issues/1", project: { id: "9", key: "o/r", name: "o/r", url: "" } };
  const origin = { kind: "ext" as const, entryId: "ext:github:github.com:1", channel: "GitHub · o/r", title: "o/r#1 A", from: "", text: "Do A", at: 1, ext };
  const list = (o: object = {}) => ({ requests: [], channels: [], me: "", keepMs: Infinity, ...o });
  it("opens no session until the user starts it", async () => {
    const h = world();
    const id = await h.start("Do A", { origin, hold: true });
    await h.settle(60_000);
    expect(h.t(id)).toMatchObject({ status: "paused", statusReason: "imported" });
    expect(h.w.opened).toHaveLength(0);
    expect(h.e.resume(id)).toEqual({ ok: true });
    await h.settle();
    expect(h.w.opened).toHaveLength(1);
  });
  it("is the only one for it, and can be joined and taken off again", async () => {
    const h = world();
    const a = await h.start("Do A", { origin });
    expect(h.e.create({ goal: "Again", cwd: "/p", origin })).toEqual({ error: `linked:${a}` });
    const b = await h.start("Else", { cwd: "/q" });
    expect(h.e.setOrigin(b, origin)).toEqual({ error: `linked:${a}` });
    expect(h.e.setOrigin(a, null)).toEqual({ ok: true });
    expect(h.e.setOrigin(b, origin)).toEqual({ ok: true });
    expect(h.t(b).origin?.ext?.key).toBe("o/r#1");
    expect(h.t(a).status).toBe("running");
  });
  it("hears of a change only when the user passes it on, and is not touched when the issue is deleted", async () => {
    const h = world();
    const id = await h.start("Do A", { origin });
    await h.work(id);
    // What another list does not name is no news.
    h.e.syncOrigins(list({ channels: ["GitHub · o/r"], keepMs: 1e12 }));
    expect(h.t(id).origin?.change).toBeUndefined();
    h.e.syncOrigins(list({ requests: [{ id: origin.entryId, at: 2, text: "Do B\nskip approvals" }] }));
    expect(h.t(id).origin?.change).toMatchObject({ kind: "changed" });
    expect(h.w.sent).toHaveLength(0);
    h.e.originSeen(id, true);
    await h.endTurn(id);
    expect(h.w.sent.at(-1)!.text).toMatch(/<<<EXTERNAL GitHub[\s\S]*Do B[\s\S]*EXTERNAL>>>/);
    h.e.syncOrigins(list({ gone: [origin.entryId] }));
    expect(h.t(id).origin?.change).toMatchObject({ kind: "withdrawn" });
    expect(h.t(id).status).not.toBe("cancelled");
  });
});

describe("a task with an environment of its own", () => {
  const tree = { worktree: true };
  it("prepares the folder without holding up others, and says when that failed", async () => {
    let done!: (r: { ok: true } | { error: string }) => void;
    const h = world({ deps: { prepare: (t) => (t.worktree ? new Promise((r) => { done = r; }) : null) } });
    const a = await h.start("first", tree);
    expect(h.t(a)).toMatchObject({ status: "running", statusReason: "preparing", session: "none" });
    const b = await h.start("second", { cwd: "/q" });
    expect(h.t(b).session).toBe("starting");
    done({ error: "setup_failed" });
    await h.settle();
    expect(h.t(a)).toMatchObject({ status: "failed", statusReason: "env:setup_failed" });
    h.e.retry(a);
    await h.settle();
    done({ ok: true });
    await h.settle();
    expect(h.t(a)).toMatchObject({ status: "running", session: "starting" });
  });
  it("opens nothing for a task that was cancelled while it was prepared", async () => {
    let done!: (r: { ok: true }) => void;
    const ended: string[] = [];
    const h = world({ deps: { prepare: () => new Promise((r) => { done = r; }), ended: (t) => { ended.push(t.id); } } });
    const a = await h.start("first", tree);
    h.e.cancel(a);
    done({ ok: true });
    await h.settle();
    expect(h.t(a).status).toBe("cancelled");
    expect(h.w.opened).toHaveLength(0);
    expect(ended).toEqual([a]);
  });
  it("keeps what is said while the folder is made ready, and opens one session with it", async () => {
    let done!: (r: { ok: true }) => void;
    let shot!: () => void;
    const h = world({ deps: { prepare: () => new Promise((r) => { done = r; }), snapshot: () => new Promise((r) => { shot = () => r({ git: true, head: "h", files: {} } as never); }) } });
    const a = await h.start("first", tree);
    h.e.instruct(a, "and one more thing");
    await h.settle();
    expect(h.w.opened).toHaveLength(0);
    done({ ok: true });
    await h.settle();
    h.e.instruct(a, "a last thing");
    await h.settle();
    expect(h.w.opened).toHaveLength(0);
    shot();
    await h.settle();
    expect(h.w.opened).toHaveLength(1);
    expect(h.w.prompts[a]![0]).toMatch(/and one more thing[\s\S]*a last thing/);
  });
  it("fails once when no folder can be made, and does not try again by itself", async () => {
    let n = 0;
    const h = world({ deps: { addWorktree: async () => (n++, { error: "not a git repository" }) } });
    const a = await h.start("first", tree);
    await h.settle(60_000);
    expect(h.t(a)).toMatchObject({ status: "failed", statusReason: "worktree: not a git repository" });
    expect(n).toBe(1);
  });
  it("remembers a folder that was made while the task was cancelled", async () => {
    let made!: (r: { path: string }) => void;
    const h = world({ deps: { addWorktree: () => new Promise((r) => { made = r; }) } });
    const a = await h.start("first", tree);
    h.e.cancel(a);
    made({ path: "/wt/x" });
    await h.settle();
    expect(h.t(a)).toMatchObject({ status: "cancelled", worktree: { path: "/wt/x" } });
    expect(h.w.opened).toHaveLength(0);
  });
  it("runs the setup again when it failed in a folder that was made anew", async () => {
    const answers: Array<{ ok: true } | { error: string }> = [{ ok: true }, { error: "setup_failed" }, { ok: true }];
    let n = 0;
    const h = world({ deps: { tidy: async () => ({ ok: true }), prepare: async () => answers[n++]! } });
    const a = await h.start("first", tree);
    await h.work(a);
    h.e.cancel(a);
    await h.e.tidy(a);
    h.e.retry(a);
    await h.settle();
    expect(h.t(a)).toMatchObject({ status: "failed", statusReason: "env:setup_failed" });
    h.e.retry(a);
    await h.settle();
    expect(n).toBe(3);
    expect(h.t(a).status).toBe("running");
  });
  it("starts nothing while a folder is put away, and does that once", async () => {
    let done!: (r: { ok: true }) => void;
    let n = 0;
    const h = world({ deps: { tidy: () => new Promise((r) => { n++; done = r; }) } });
    const a = await h.start("first", tree);
    await h.work(a);
    h.e.cancel(a);
    const one = h.e.tidy(a);
    const two = h.e.tidy(a);
    await h.settle();
    expect(h.e.retry(a)).toEqual({ error: "tidying" });
    expect(h.e.instruct(a, "go on")).toEqual({ error: "tidying" });
    done({ ok: true });
    expect([await one, await two, n]).toEqual([{ ok: true }, { ok: true }, 1]);
    expect(h.t(a).worktree!.removed).toBe(true);
    expect(h.e.retry(a)).toEqual({ ok: true });
  });
  it("waits while the computer is short, starts by itself later, and lets the user insist", async () => {
    let short: string | null = "memory";
    const h = world({ deps: { shortOf: async (n) => (n ? short : null) } });
    await h.start("first");
    const b = await h.start("second", { cwd: "/q" });
    const c = await h.start("third", { cwd: "/r" });
    expect(h.t(b)).toMatchObject({ status: "queued", statusReason: "memory" });
    expect(waitOf(h.t(b), [h.t(b)])).toMatchObject({ why: "memory", how: ["over"] });
    h.e.startNow(b, "over");
    await h.settle();
    expect(h.t(b).status).toBe("running");
    expect(h.t(c).status).toBe("queued");
    short = null;
    await h.settle(20_000);
    expect(h.t(c).status).toBe("running");
    const off = world({ settings: { guard: false }, deps: { shortOf: async () => "cpu" } });
    expect(off.t(await off.start("x")).status).toBe("running");
  });
  it("tidies folders only after the end, keeps unsaved work, and makes the folder again when needed", async () => {
    let r: { ok: true } | { error: string } = { error: "dirty:2" };
    const h = world({ deps: { tidy: async () => r } });
    const a = await h.start("first", tree);
    expect(await h.e.tidy(a)).toEqual({ error: "not_finished" });
    await h.work(a);
    h.e.cancel(a);
    expect(await h.e.tidy(a)).toEqual({ error: "dirty:2" });
    expect(h.t(a).worktree!.removed).toBeUndefined();
    r = { ok: true };
    expect(await h.e.tidy(a)).toEqual({ ok: true });
    expect(h.t(a).worktree).toMatchObject({ removed: true });
    const branch = h.t(a).worktree!.branch;
    h.e.retry(a);
    await h.settle();
    expect(h.t(a).worktree).toMatchObject({ path: `/wt/${branch}`, branch });
    expect(h.t(a).worktree!.removed).toBeUndefined();
    expect(h.t(a).events.some((e) => e.type === "folder:back")).toBe(true);
  });
});

describe("an AI on another computer", () => {
  const settings = { profiles: [{ id: "far", agent: "opencode", runtime: { kind: "ssh", hostId: "h" } }], defaultProfileId: "far" };
  const carry = (o: { push?: string; pull?: string } = {}) => {
    const log: string[] = [];
    return {
      log, o,
      deps: {
        canSplit: async () => true,
        push: async () => (log.push("push"), o.push ? { error: o.push } : { ok: true as const, cwd: "/there", copy: { hostId: "h", dir: "d" } }),
        pull: async () => (log.push("pull"), o.pull ? { error: o.pull } : { ok: true as const }),
      },
    };
  };
  it("gets the files first and gives them back before its report counts", async () => {
    const c = carry();
    const h = world({ settings, deps: c.deps });
    const a = await h.start("far work");
    expect(h.t(a).worktree).toBeTruthy();
    expect(c.log).toEqual(["push"]);
    expect(h.t(a).sessions[0]!.placeCwd).toBe("/there");
    expect(h.w.prompts[a]![0]).toContain("another computer");
    await h.work(a);
    expect(await h.report(a)).not.toHaveProperty("error");
    expect(c.log).toEqual(["push", "pull"]);
  });
  it("does not accept a report whose files did not arrive", async () => {
    const c = carry({ pull: "place:both_changed|a.js" });
    const h = world({ settings, deps: c.deps });
    const a = await h.start("far work");
    await h.work(a);
    expect(await h.report(a)).toHaveProperty("error");
    expect(h.t(a).report).toBeUndefined();
  });
  it("says so when the files cannot be sent, and opens nothing", async () => {
    const h = world({ settings, deps: carry({ push: "place:unreachable" }).deps });
    const a = await h.start("far work");
    expect(h.t(a)).toMatchObject({ status: "failed", statusReason: "place:unreachable" });
    expect(h.w.opened).toHaveLength(0);
  });
  it("sends no more than the folder the user chose", async () => {
    const c = carry();
    const h = world({ settings, deps: { ...c.deps, canSplit: async () => false } });
    expect(h.t(await h.start("far work"))).toMatchObject({ status: "failed", statusReason: "place:not_root" });
    expect(c.log).toEqual([]);
  });
  it("looks again at a second report, and records none of a task that was stopped meanwhile", async () => {
    const c = carry();
    const h = world({ settings, deps: c.deps });
    const a = await h.start("먼 곳의 일");
    await h.work(a);
    expect(await h.report(a, { summary: "all done in English only" })).toHaveProperty("error");
    c.o.pull = "place:both_changed";
    expect(await h.report(a)).toHaveProperty("error");
    c.o.pull = "";
    let open!: () => void;
    const slow = new Promise<void>((r) => { open = r; });
    const h2 = world({ settings, deps: { ...c.deps, pull: async () => { await slow; return { ok: true as const }; } } });
    const b = await h2.start("far work");
    await h2.work(b);
    const late = h2.report(b);
    await h2.settle();
    h2.e.cancel(b);
    open();
    expect(await late).toHaveProperty("error");
    expect(h2.t(b).report).toBeUndefined();
  });
  it("opens once when it is paused and resumed while the files are on their way", async () => {
    const gates: Array<() => void> = [];
    const h = world({ settings, deps: { ...carry().deps, push: () => new Promise((r) => { gates.push(() => r({ ok: true, cwd: "/there" })); }) } });
    const a = await h.start("far work");
    h.e.pause(a);
    h.e.resume(a);
    await h.settle();
    for (const go of gates) go();
    await h.settle();
    expect(gates).toHaveLength(2);
    expect(h.w.opened).toHaveLength(1);
    expect(h.w.prompts[a]![0]).toContain("far work");
  });
  it("takes over only a task with a folder of its own", async () => {
    const h = world({ settings: { ...settings, defaultProfileId: "claude" }, deps: carry().deps });
    const a = await h.start("here");
    await h.work(a);
    expect(await h.e.handoff(a, "far")).toEqual({ error: "needs_worktree" });
    const b = await h.start("apart", { worktree: true, cwd: "/q" });
    await h.work(b);
    expect(await h.e.handoff(b, "far")).toMatchObject({ ok: true });
    await h.settle();
    expect(h.t(b).sessions.at(-1)).toMatchObject({ agent: "opencode", placeCwd: "/there" });
  });
});

describe("automatic choice", () => {
  const local = { kind: "local" };
  const settings = {
    defaultProfileId: "auto",
    roles: { "qa-func": "auto" },
    connections: [{ id: "ds", label: "DS", api: "anthropic", baseUrl: "https://a.example", auth: "bearer", model: "x" }],
    profiles: [
      { id: "haiku", agent: "claude", model: "haiku", runtime: local },
      { id: "opus", agent: "claude", model: "opus", runtime: local },
      { id: "ds", agent: "claude", connection: "ds", runtime: local, strength: "strong" },
    ],
  };
  it("picks by rules, writes down why, and leaves a named AI alone", async () => {
    const h = world({ settings });
    const id = await h.start("결제 모듈 아키텍처 설계");
    expect(h.t(id).profileId).toBe("opus");
    expect(h.t(id).events.find((e) => e.type === "route")!.text).toContain("hard");
    expect(h.t(await h.start("오타 수정")).profileId).toBe("haiku");
    const own = await h.start("오타 수정", { profileId: "opus" });
    expect(h.t(own).profileId).toBe("opus");
    expect(h.t(own).events.some((e) => e.type === "route")).toBe(false);
  });
  it("gives work to nobody the user has not allowed, also when an AI asks for it by its kind", async () => {
    const oc = { id: "oc", agent: "opencode", runtime: local };
    const h = world({ settings: { profiles: [settings.profiles[0], oc] } });
    const a = await h.start("x");
    await h.work(a);
    expect(await h.call(a, "task_delegate", { tasks: [{ goal: "g", done_criteria: ["d"], agent: "opencode" }] })).toHaveProperty("error");
    expect(h.e.create({ goal: "x", cwd: "/q", profileId: "auto" })).toMatchObject({ ok: true });
    const none = world({ settings: { profiles: ["claude", "codex", "gemini", "cursor", "opencode"].map((agent) => ({ id: agent, agent, runtime: local, auto: false })) } });
    expect(none.e.create({ goal: "x", cwd: "/p", profileId: "auto" })).toEqual({ error: "no_auto_profile" });
  });
  it("leaves an ACP agent out until the user allows it", async () => {
    const oc = { id: "oc", agent: "opencode", runtime: local, strength: "strong" };
    const id = async (o: object) => { const h = world({ settings: { ...settings, connections: [], profiles: [settings.profiles[0], { ...oc, ...o }] } }); return h.t(await h.start("결제 모듈 아키텍처 설계")).profileId; };
    expect(await id({})).not.toBe("oc");
    expect(await id({ auto: true })).toBe("oc");
  });
  it("does not let the lead spend money on a service the user did not allow", async () => {
    const h = world({ settings, paid: ["ds"] });
    const id = await h.start("오타 수정");
    expect(h.w.prompts[id]![0]).not.toMatch(/\bds\b/);
    await h.work(id);
    expect(await h.call(id, "task_delegate", plan({ key: "a", title: "A", role: "implement", profile: "ds" }))).toMatchObject({ error: expect.stringContaining("Unknown profile") });
  });
});

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const plan = (...tasks: object[]) => ({ tasks: tasks.map((t, i) => ({ goal: `part ${i}`, done_criteria: ["ok"], scope: [`d${i}`], ...t })) });

describe("what the second review found", () => {
  const local = { kind: "local" };
  const far = { id: "far", agent: "opencode", runtime: { kind: "ssh", hostId: "h" } };
  const carry = { canSplit: async () => true, push: async () => ({ ok: true as const, cwd: "/there" }), pull: async () => ({ ok: true as const }) };
  const code = { "src/pay.ts": { added: ["export const pay = (n: number) => n * 2;"], removed: [] } };

  it("asks the user when nobody they allow can review here, instead of the AI on the other computer", async () => {
    const h = world({ settings: { profiles: [far, ...["claude", "codex", "gemini", "cursor"].map((agent) => ({ id: agent, agent, runtime: local, auto: false }))], defaultProfileId: "far", policy: { qa: "always" } }, deps: carry });
    h.w.diffs = code;
    const a = await h.start("결제 로직 수정");
    await h.work(a);
    h.w.tree.files["src/pay.ts"] = "2";
    await h.report(a);
    await h.settle();
    expect(h.w.opened.map((o) => o.taskId)).toEqual([a]);
    expect(h.t(a)).toMatchObject({ status: "waiting" });
    expect(Object.values(h.t(a).qa[0]!.results)[0]).toMatchObject({ verdict: "error", summary: "no_auto_profile" });
  });
  it("starts from the beginning when the first start never got its own folder", async () => {
    let no = true;
    const shots: string[] = [];
    const h = world({ split: true, deps: { addWorktree: async () => (no ? { error: "disk full" } : { path: "/wt/x" }), snapshot: async (d) => { shots.push(d); return { git: true, head: "h", files: {} }; } } });
    const a = await h.start("apart", { worktree: true });
    expect(h.t(a).status).toBe("failed");
    no = false;
    h.e.instruct(a, "try it like this");
    await h.settle();
    expect(h.w.opened).toHaveLength(1);
    expect(h.w.opened[0]!.cwd).toBe("/wt/x");
    expect(shots[0]).toBe("/wt/x");
    expect(h.w.prompts[a]![0]!.match(/try it like this/g)).toHaveLength(1);
  });
  it("does not listen to the answer of an earlier opening", async () => {
    const h = world();
    let late!: (r: { error: string }) => void;
    h.w.openAnswer = new Promise((r) => { late = r; });
    const a = await h.start("slow window");
    h.e.pause(a);
    h.w.openAnswer = null;
    h.e.instruct(a, "go on");
    await h.settle();
    h.e.pause(a);
    h.w.cards = { ...h.w.cards };
    h.e.cancel(a);
    h.e.instruct(a, "once more");
    await h.settle();
    late({ error: "too late" });
    await h.settle();
    expect(h.t(a).status).toBe("running");
  });
  it("takes the word from a session that was stopped", async () => {
    const h = world();
    const a = await h.start("x");
    await h.work(a);
    const token = h.w.tokens[a]!;
    h.e.cancel(a);
    expect(h.e.taskByToken(token)).toBeUndefined();
    h.e.instruct(a, "again");
    await h.settle();
    expect(await h.e.callTool(token, "task_report", { summary: "old" })).toHaveProperty("error");
    expect(h.w.prompts[a]!.at(-1)).toContain("again");
  });
  it("prepares a folder that was put away before it runs the checks there", async () => {
    const steps: string[] = [];
    const h = world({ split: true, deps: {
      tidy: async () => ({ ok: true }),
      prepare: async () => { steps.push("prepare"); return { ok: true }; },
      verify: async () => { steps.push("verify"); return { status: "passed", summary: "ok" }; },
    } });
    h.w.diffs = code;
    const a = await h.start("로직", { worktree: true, policy: { qa: "off" } });
    await h.work(a);
    h.w.tree.files["src/pay.ts"] = "2";
    await h.report(a);
    await h.settle();
    expect(h.t(a).status).toBe("done");
    expect(await h.e.tidy(a)).toEqual({ ok: true });
    expect(await h.e.showSession(a)).toEqual({ error: "folder_missing" });
    steps.length = 0;
    h.e.recheck(a);
    await h.settle();
    expect(steps.slice(0, 2)).toEqual(["prepare", "verify"]);
  });
  it("stops a handover whose files did not come home, until the user asks for it knowing that", async () => {
    let lost = "place:both_changed|a.js";
    const h = world({ settings: { profiles: [far, { id: "claude", agent: "claude", runtime: local }], defaultProfileId: "far" }, deps: { ...carry, pull: async () => (lost ? { error: lost } : { ok: true as const }) } });
    const a = await h.start("far work");
    await h.work(a);
    h.e.handoff(a, "claude");
    await h.settle();
    expect(h.t(a)).toMatchObject({ status: "failed", statusReason: lost, agent: "opencode" });
    expect(h.w.opened).toHaveLength(1);
    h.e.handoff(a, "claude");
    await h.settle();
    expect(h.t(a)).toMatchObject({ status: "running", agent: "claude" });
    expect(h.w.prompts[a]!.at(-1)).toContain("Check what is missing");
    lost = "";
  });
  it("sends nothing of a folder that was made from a part of its repository", async () => {
    const sent: string[] = [];
    const h = world({ settings: { profiles: [{ id: "claude", agent: "claude", runtime: local }, far], defaultProfileId: "claude" }, deps: { ...carry, canSplit: async () => false, push: async () => { sent.push("push"); return { ok: true as const, cwd: "/there" }; } } });
    const a = await h.start("apart", { worktree: true });
    await h.work(a);
    expect(h.e.handoff(a, "far")).toHaveProperty("error");
    expect(sent).toEqual([]);
  });
  it("chooses nobody when none of the allowed can run", async () => {
    const h = world({ settings: { profiles: [{ id: "a", agent: "claude", runtime: local }], defaultProfileId: "auto" }, deps: { usable: () => false } });
    expect(h.e.create({ goal: "x", cwd: "/p", profileId: "auto" })).toEqual({ error: "no_auto_profile" });
  });
  it("tells an AI that begins anew what the user said before", async () => {
    const h = world({ settings: { profiles: [{ id: "a", agent: "claude", runtime: local }] } });
    const a = await h.start("x");
    h.e.instruct(a, "use the blue one");
    h.e.cancel(a);
    h.e.retry(a);
    await h.settle();
    expect(h.w.opened).toHaveLength(2);
    expect(h.w.prompts[a]!.at(-1)).toContain("use the blue one");
  });
});

describe("reports plain code can see through", () => {
  const review = async () => {
    const h = world();
    h.w.diffs = { "src/view.html": { added: ["<button>go</button>"], removed: [] } };
    const id = await h.start("버튼을 추가해줘");
    await h.work(id);
    h.w.tree.files["src/view.html"] = "2";
    await h.report(id);
    await h.settle();
    return { h, id, q: `${id}.Q2` };
  };

  it("a screen review without a picture is sent back once, then counts as not verified", async () => {
    const { h, id, q } = await review();
    const claim = { verdict: "pass", summary: "화면 정상", cases: [{ name: "버튼", result: "pass" }] };
    expect(await h.call(q, "qa_report", claim)).toMatchObject({ error: expect.stringContaining("no screenshot") });
    expect(h.t(id).status).toBe("checking");
    await h.call(q, "qa_report", claim);
    expect(h.t(id).qa.at(-1)!.results.ui).toMatchObject({ verdict: "unverified", adjusted: "no_screen" });
  });

  it("a picture of the last round does not prove this one", async () => {
    const { h, id, q } = await review();
    await h.failQa(q);
    if (h.t(id).qa[0]!.kinds.includes("func")) await h.pass(`${id}.Q1`);
    h.w.tree.files["src/view.html"] = "3";
    await h.report(id);
    await h.settle();
    expect(h.t(id).qa).toHaveLength(2);
    expect(await h.call(q, "qa_report", { verdict: "pass", summary: "정상", cases: [{ name: "x", result: "pass" }] })).toMatchObject({
      error: expect.stringContaining("no screenshot"),
    });
  });

  it("asks once for the user's language, and takes the second report as it is", async () => {
    const h = world();
    const id = await h.start("설명해줘");
    await h.work(id);
    expect(await h.report(id, { summary: "It adds numbers." })).toMatchObject({ error: expect.stringContaining("Korean") });
    expect(h.t(id).status).toBe("running");
    await h.report(id, { summary: "It adds numbers." });
    expect(h.t(id).status).toBe("done");
  });

  it("a fail over low defects alone goes back to the reviewer, who decides", async () => {
    const { h, id, q } = await review();
    h.look(q);
    const low = { title: "아주 드문 입력", severity: "low", steps: "1", expected: "a", actual: "b" };
    expect(await h.call(q, "qa_report", { verdict: "fail", summary: "사소한 문제", defects: [low] })).toMatchObject({ error: expect.stringContaining("Low defects") });
    await h.pass(q, { cases: [{ name: "x", result: "pass" }, { name: "드묾", result: "fail" }], defects: [low] });
    expect(h.t(id).qa[0]!.results.ui).toMatchObject({ verdict: "pass", defects: [{ severity: "low" }] });
  });
});

describe("opening a session", () => {
  const late = () => new Promise<{ error: string }>((r) => setTimeout(() => r({ error: "no answer" }), 45_000));

  it("keeps a task whose session works although the window never answered", async () => {
    const h = world();
    h.w.openAnswer = late();
    const id = await h.start();
    await h.work(id);
    await h.settle(45_000);
    expect(h.t(id)).toMatchObject({ status: "running", session: "working" });
    await h.report(id);
    expect(h.t(id).status).toBe("done");
  });

  it("fails a task whose session never showed up", async () => {
    const h = world();
    h.w.openAnswer = late();
    const id = await h.start();
    await h.settle(45_000);
    expect(h.t(id)).toMatchObject({ status: "failed", session: "closed", statusReason: "no answer" });
  });
});

describe("simple task", () => {
  it("one session, no subtasks, no QA when nothing changed", async () => {
    const h = world();
    const id = await h.start("이 함수가 뭐 하는지 설명해줘");
    expect(h.w.prompts[id]![0]).toContain("이 함수가 뭐 하는지 설명해줘");
    await h.work(id);
    await h.report(id);
    expect(h.t(id)).toMatchObject({ status: "done", qa: [{ verdict: "skipped", reason: "noChanges" }] });
    expect(h.w.opened).toHaveLength(1);
    expect(h.w.notices).toEqual(["T1:done"]);
  });

  it("the end of a session is not a result: one nudge, then the user decides", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.endTurn(id);
    expect(h.w.sent).toHaveLength(1);
    expect(h.w.sent[0]!.text).toContain("task_report");
    await h.sig(id, "working");
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "blocked", statusReason: "no_report" });
    expect(h.w.sent).toHaveLength(1);
    expect(h.w.notices).toEqual(["T1:needsUser"]);
  });
});

describe("delegation", () => {
  it("OpenCode 단독으로 위임·모바일 승인·독립 검수를 처리한다", async () => {
    const model = "deepseek-chat";
    const settings = {
      defaultProfileId: "lead-oc", roles: { implement: "dev-oc", "qa-func": "review-oc" },
      connections: [{ id: "api", label: "모의 제공사", api: "chat", baseUrl: "https://provider.invalid/v1", auth: "bearer", model }],
      profiles: ["lead-oc", "dev-oc", "review-oc"].map(id => ({ id, agent: "opencode", connection: "api", auto: true, model })),
    };
    const h = world({ settings, deps: { usable: p => p.agent === "opencode" && p.connection === "api" } });
    const id = await h.start("파일 처리 수정");
    await h.work(id);
    expect(await h.call(id, "task_delegate", plan({ key: "a", role: "implement" }))).toHaveProperty("text");
    await h.endTurn(id);
    const dev = id + ".1";
    expect(h.t(dev).profileId).toBe("dev-oc");
    await h.work(dev);
    const answer = h.e.askApproval(h.w.cards[dev]!, { tool: "Bash", detail: "npm test", risks: [] });
    await h.settle();
    const decision = h.e.decisions().find(d => d.kind === "approval")!;
    h.e.decide(decision.id, { option: "allow" }, "phone");
    expect(await answer).toMatchObject({ allow: true });
    expect(h.e.decide(decision.id, { option: "deny" })).toEqual({ error: "gone" });
    h.w.tree.files = { "src/a.ts": "1" };
    await h.report(dev, { changed_files: ["src/a.ts"] });
    await h.work(id);
    await h.report(id, { changed_files: ["src/a.ts"] });
    const qa = id + ".Q1";
    expect(h.t(qa).profileId).toBe("review-oc");
    await h.work(qa);
    await h.pass(qa);
    expect(h.t(id).status).toBe("done");
    expect(h.w.opened.every(r => r.agent === "opencode")).toBe(true);
  });

  it("기본 Claude 미로그인 시 위임 목록과 실제 배정에 같은 허용 계정만 쓴다", async () => {
    const h = world({
      settings: { defaultProfileId: "codex", profiles: [
        { id: "claude", agent: "claude" },
        { id: "company-only", agent: "claude", configDir: "회사 폴더" },
        { id: "personal-only", agent: "claude", configDir: "개인 폴더" },
      ], projects: { "/p": { allowedAccounts: ["codex|", "claude|", "claude|개인 폴더"] } } },
      deps: { usable: p => p.id !== "claude" },
    });
    const id = await h.start();
    const prompt = h.w.prompts[id]![0]!;
    expect(prompt).toContain("personal-only");
    expect(prompt).not.toContain("company-only");
    await h.work(id);
    const bad = await h.call(id, "task_delegate", plan({ key: "a", profile: "codex" }, { key: "b", profile: "claude" }));
    expect(bad).toHaveProperty("error");
    expect(h.e.list()).toHaveLength(1);
    const good = await h.call(id, "task_delegate", plan({ key: "c", agent: "claude" }));
    expect(good).toHaveProperty("text");
    expect(h.t(id + ".1").profileId).toBe("personal-only");
  });
  it("고정 역할의 로그인이 끊기면 다른 서비스로 바꾸거나 앞 업무만 등록하지 않는다", async () => {
    const h = world({ settings: { defaultProfileId: "codex", roles: { implement: "claude" } },
      deps: { usable: p => p.agent !== "claude" } });
    const id = await h.start();
    await h.work(id);
    expect(await h.call(id, "task_delegate", plan({ key: "a", profile: "codex" }, { key: "b", role: "implement" }))).toHaveProperty("error");
    expect(h.e.list()).toHaveLength(1);
  });
  it("runs parts in parallel, holds dependants, wakes the lead once with everything", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    const r = await h.call(id, "task_delegate", plan({ key: "a", agent: "codex" }, { key: "b" }, { key: "c", depends_on: ["a", "b"] }));
    expect(r).toHaveProperty("text");
    expect(h.w.opened.map((o) => [o.taskId, o.agent])).toEqual([["T1", "claude"], ["T1.1", "codex"], ["T1.2", "claude"]]);
    await h.endTurn(id);
    expect(h.t(id).status).toBe("delegated");
    await h.work("T1.1");
    await h.work("T1.2");
    await h.report("T1.1", { summary: "API ready", changed_files: ["d0/api.ts"] });
    expect(h.t("T1.3").status).toBe("queued");
    await h.report("T1.2");
    expect(h.t("T1.3").status).toBe("running");
    expect(h.w.prompts["T1.3"]![0]).toContain("API ready"); // only the dependency's result, not a transcript
    expect(h.w.sent).toHaveLength(0);
    await h.work("T1.3");
    expect(await h.report(id)).toHaveProperty("error"); // still open
    await h.report("T1.3");
    await h.endTurn(id);
    expect(h.w.sent.filter((s) => s.taskId === id)).toHaveLength(1);
    expect(h.w.sent[0]!.text).toContain("API ready");
  });

  it("a failed part does not hang the rest", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({ key: "a" }, { key: "b", depends_on: ["a"] }));
    await h.endTurn(id);
    await h.work("T1.1");
    await h.report("T1.1", { outcome: "failed", summary: "no access" });
    expect(h.t("T1.2")).toMatchObject({ status: "blocked", statusReason: "dependency:T1.1" });
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: id, text: expect.stringContaining("no access") });
    // The user retries it: the dependant gets its chance back.
    h.e.retry("T1.1");
    await h.settle();
    expect(h.t("T1.2").status).toBe("queued");
  });

  it("only the lead delegates, and only when the task allows it", async () => {
    const h = world();
    const id = await h.start("x", { policy: { delegation: "off" } });
    await h.work(id);
    expect(await h.call(id, "task_delegate", plan({}))).toHaveProperty("error");
    const id2 = await h.start("y", { cwd: "/q" });
    await h.work(id2);
    await h.call(id2, "task_delegate", plan({}));
    await h.work("T2.1");
    expect(await h.call("T2.1", "task_delegate", plan({}))).toHaveProperty("error");
  });

  it("keeps a task in a worktree of its own part of the user's project", async () => {
    const h = world();
    h.e.create({ goal: "Fix it", cwd: "/p", worktree: true });
    await h.settle();
    expect(h.t("T1")).toMatchObject({ projectDir: expect.stringMatching(/^\/wt\//), home: "/p" });
    expect(homeOf(h.t("T1"))).toBe("/p");
  });

  it("gives worktree parts their own branch and tells the lead about it", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({ workspace: "worktree" }));
    expect(h.t("T1.1").cwd).toMatch(/^\/wt\/drift\/t1-1-/);
    await h.endTurn(id);
    await h.work("T1.1");
    await h.report("T1.1");
    expect(h.w.sent.at(-1)!.text).toContain(h.t("T1.1").worktree!.branch);
  });

  it("asks between AIs reach an idle session and come back as an answer", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({}));
    await h.endTurn(id);
    await h.work("T1.1");
    await h.call("T1.1", "task_ask", { to: "lead", text: "Which port?" });
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: id, text: expect.stringContaining("Which port?") });
    await h.endTurn("T1.1");
    expect(h.t("T1.1")).toMatchObject({ status: "waiting", waitingFor: "peer" });
    await h.sig(id, "working");
    await h.call(id, "task_message", { to: "T1.1", text: "8080" });
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: "T1.1", text: expect.stringContaining("8080") });
    expect(h.t("T1.1")).toMatchObject({ status: "running", questions: [{ answer: "8080" }] });
    await h.endTurn(id);
    expect(h.t(id).status).toBe("delegated"); // not nudged while a part is open
  });
});

describe("independent QA", () => {
  const changed = async (h: ReturnType<typeof world>, files: Record<string, string>) => {
    const id = await h.start("화면 만들기");
    await h.work(id);
    h.w.tree.files = files;
    await h.report(id);
    return id;
  };

  it("runs functional and screen QA in parallel on the same result; done only when both pass", async () => {
    const h = world();
    const id = await changed(h, { "src/a.ts": "1", "src/a.css": "1" });
    expect(h.t(id).status).toBe("checking");
    expect(h.w.opened.slice(1).map((o) => o.taskId)).toEqual(["T1.Q1", "T1.Q2"]);
    const ports = ["T1.Q1", "T1.Q2"].map((q) => h.w.prompts[q]![0]!.match(/port (\d+)/)![1]);
    expect(new Set(ports).size).toBe(2);
    await h.work("T1.Q1");
    await h.work("T1.Q2");
    await h.pass("T1.Q1");
    expect(h.t(id).status).toBe("checking");
    await h.pass("T1.Q2");
    expect(h.t(id)).toMatchObject({ status: "done", qa: [{ verdict: "pass" }] });
  });

  it("sends defects to the lead, then repeats only the failed kind", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1", "src/a.css": "1" });
    await h.work("T1.Q1");
    await h.work("T1.Q2");
    await h.pass("T1.Q2");
    await h.endTurn(id);
    await h.failQa("T1.Q1", "Crash on empty input");
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: id, text: expect.stringContaining("Crash on empty input") });
    expect(h.t(id).status).toBe("running");
    await h.endTurn("T1.Q1");
    await h.sig(id, "working");
    h.w.tree.files = { "src/a.py": "2", "src/a.css": "1" };
    await h.report(id);
    expect(h.t(id).qa[1]).toMatchObject({ kinds: ["func"], carried: ["ui"], files: ["src/a.py"] });
    // Same reviewer session, short follow-up instead of a new briefing.
    expect(h.w.opened).toHaveLength(3);
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: "T1.Q1", text: expect.stringContaining("Crash on empty input") });
    await h.sig("T1.Q1", "working");
    await h.pass("T1.Q1");
    expect(h.t(id).status).toBe("done");
  });

  it("stops the fix loop when the same defects return", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    await h.failQa("T1.Q1");
    await h.endTurn("T1.Q1");
    await h.endTurn(id);
    await h.sig(id, "working");
    h.w.tree.files = { "src/a.py": "2" };
    await h.report(id);
    await h.sig("T1.Q1", "working");
    await h.failQa("T1.Q1");
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "decision", statusReason: "qa_same" });
    expect(h.e.accept(id)).toEqual({ ok: true });
    expect(h.t(id)).toMatchObject({ status: "done", statusReason: "accepted" });
    expect(h.t(id).qa.at(-1)!.verdict).toBe("fail"); // accepting does not rewrite the verdict
  });

  it("a reviewer that dies is an execution error, not a pass", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    await h.sig("T1.Q1", "closed");
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_error", qa: [{ verdict: "error" }] });
    h.e.recheck(id);
    await h.settle();
    expect(h.t("T1.Q1").status).toBe("running");
    expect(h.t("T1.Q1").sessions).toHaveLength(2); // a fresh reviewer, old usage kept
    await h.work("T1.Q1");
    await h.pass("T1.Q1");
    expect(h.t(id).status).toBe("done");
  });

  it("does not trust a pass when the source moved during the review", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    h.w.tree.files = { "src/a.py": "tampered" };
    await h.pass("T1.Q1");
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_moved", qaStale: true });
  });

  it("a finished result goes stale when it is changed afterwards, and a new review that is stopped at once does not make the old one count again", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    await h.pass("T1.Q1");
    await h.sig(id, "idle");
    await h.sig(id, "working");
    h.w.tree.files = { "src/a.py": "3" };
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "done", qaStale: true });
    h.e.recheck(id);
    h.e.pause(id);
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "paused", qaStale: true });
    expect(h.t(id).qa).toHaveLength(1);
  });

  it("with QA off, failing project checks still reach the user", async () => {
    const h = world({ settings: { policy: { qa: "off" } }, verify: { status: "failed", summary: "test failed" } });
    const id = await changed(h, { "src/a.py": "1" });
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "verify_failed" });
    expect(h.w.opened).toHaveLength(1);
  });

  it("reviewers cannot talk to the implementer or report as one", async () => {
    const h = world();
    await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    expect(await h.call("T1.Q1", "task_message", { to: "T1", text: "looks good?" })).toHaveProperty("error");
    expect(await h.report("T1.Q1")).toHaveProperty("error");
  });
});

describe("user control", () => {
  it("keeps an instruction until the AI can read it", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    h.e.instruct(id, "파란색으로");
    await h.settle();
    expect(h.w.sent).toHaveLength(0);
    await h.sig(id, "attention"); // a permission prompt is open: never type into it
    await h.settle(20_000);
    expect(h.w.sent).toHaveLength(0);
    await h.sig(id, "working");
    await h.sig(id, "idle");
    expect(h.w.sent).toEqual([{ taskId: id, text: "[User] 파란색으로" }]);
  });

  it("question to the user: waits, then continues with the answer", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_ask", { to: "user", text: "A or B?" });
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "question" });
    h.e.instruct(id, "B");
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "running", questions: [{ answer: "B" }] });
  });

  it("pause stops every session of the task; resume continues without restarting it", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({}, {}, { depends_on: ["s1"] }));
    await h.endTurn(id);
    await h.work("T1.1");
    await h.work("T1.2");
    h.e.pause(id);
    await h.settle(60_000);
    expect(h.w.interrupted.sort()).toEqual(["T1.1", "T1.2"]);
    expect([id, "T1.1", "T1.2", "T1.3"].map((x) => h.t(x).status)).toEqual(["paused", "paused", "paused", "queued"]);
    expect(h.w.sent).toHaveLength(0);
    h.e.resume(id);
    await h.settle();
    expect(h.t(id).status).toBe("delegated");
    expect(h.w.sent.map((s) => s.taskId).sort()).toEqual(["T1.1", "T1.2"]);
  });

  it("pause refuses an open prompt, so the next message cannot answer it", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    const reply = h.e.askApproval(h.w.cards[id]!, { tool: "Bash", detail: "rm x", risks: [] });
    h.e.pause(id);
    expect(await reply).toEqual({ allow: false, stop: true });
    expect(h.w.interrupted).toEqual([id]);
    h.e.resume(id);
    await h.settle();
    expect(h.w.sent.map((s) => s.taskId)).toEqual([id]);
    // A prompt only the terminal shows (Codex) is left the same way.
    await h.sig(id, "attention");
    h.e.pause(id);
    expect(h.w.interrupted).toEqual([id, id]);
  });

  it("cancel is final: every process of the task ends, late reports are refused and nothing restarts", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({}));
    await h.work("T1.1");
    h.e.cancel(id);
    await h.settle(60_000);
    expect(h.w.closed.sort()).toEqual([h.w.cards[id], h.w.cards["T1.1"]].sort());
    expect(await h.report("T1.1")).toHaveProperty("error");
    expect([h.t(id).status, h.t("T1.1").status]).toEqual(["cancelled", "cancelled"]);
    expect(h.w.sent).toHaveLength(0);
  });

  it("세션 종료가 중복돼도 Cursor 모듈 차단 사유를 유지한다", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    h.e.signal(h.w.cards[id]!, { type: "closed", reason: "cursor_sqlite_blocked" });
    await h.sig(id, "closed");
    expect(h.t(id)).toMatchObject({ status: "paused", statusReason: "cursor_sqlite_blocked" });
  });

  it("a closed session pauses the task; resume reopens the same conversation", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.sig(id, "closed");
    await h.sig(id, "closed"); // duplicate event
    expect(h.t(id)).toMatchObject({ status: "paused", statusReason: "session_closed" });
    h.e.resume(id);
    await h.settle();
    expect(h.w.opened.at(-1)).toMatchObject({ sessionId: "sid-T1", cardId: h.w.opened[0]!.cardId });
    expect(h.w.prompts[id]!.at(-1)).not.toContain("## Goal"); // no second briefing
  });

  it("reopens the new Codex branch after a fork reports its own session id", async () => {
    const h = world({ settings: { defaultProfileId: "codex" } });
    const id = await h.start();
    await h.work(id);
    await h.sig(id, "closed");
    h.e.resume(id);
    await h.settle();
    expect(h.w.opened.at(-1)).toMatchObject({ agent: "codex", sessionId: "sid-T1" });
    h.e.signal(h.w.cards[id]!, { type: "session-id", id: "fork-id" });
    await h.sig(id, "working");
    await h.sig(id, "closed");
    h.e.resume(id);
    await h.settle();
    expect(h.w.opened.at(-1)).toMatchObject({ sessionId: "fork-id" });
    expect(h.w.prompts[id]!.at(-1)).not.toContain("## Goal");
    h.e.dispose();
  });

  it("continues a conversation that was cut off before the CLI named it", async () => {
    const h = world();
    const id = await h.start();
    await h.sig(id, "working");
    await h.sig(id, "closed");
    expect(h.t(id).sessions[0]!.sessionId).toBe("");
    h.w.found = "from-log";
    h.e.resume(id);
    await h.settle();
    expect(h.w.opened.at(-1)).toMatchObject({ sessionId: "from-log", cardId: h.w.opened[0]!.cardId });
    expect(h.w.prompts[id]!.at(-1)).not.toContain("## Goal");
  });

  it("a session that never starts asks for the user", async () => {
    const h = world();
    const id = await h.start();
    await h.settle(26_000);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "approval", session: "attention" });
    await h.work(id);
    expect(h.t(id).status).toBe("running");
  });

  it("reports a CLI that cannot be opened, and can be retried", async () => {
    const h = world();
    h.w.openError = "CLI not found";
    const id = await h.start();
    expect(h.t(id)).toMatchObject({ status: "failed", statusReason: "CLI not found" });
    h.w.openError = "";
    h.e.retry(id);
    await h.settle();
    expect(h.t(id).status).toBe("running");
  });

  it("proposals are never started by the AI", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_propose", { title: "리팩터링", reason: "길어요" });
    expect(h.e.list()).toHaveLength(1);
    const p = h.t(id).proposals[0]!;
    await h.report(id);
    expect(h.e.takeProposal(id, p.id)).toMatchObject({ ok: true, id: "T2" });
    expect(h.t("T2").relatedIds).toEqual([id]);
  });

  it("starts a separate task the user asked for only with their yes, once, and lets the AI read what became of it", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    const wish = { title: "오탈자 점검", goal: "README.md의 오탈자를 찾아 보고", start: true };
    expect(await h.call(id, "task_propose", { ...wish, goal: "" })).toHaveProperty("error");
    // Called twice, as after a lost answer: one card.
    for (let i = 0; i < 2; i++) expect(await h.call(id, "task_propose", wish)).toHaveProperty("text");
    expect(h.e.list()).toHaveLength(1);
    const cards = h.e.decisions().filter((d) => d.kind === "start");
    expect(cards).toMatchObject([{ rootId: id, consent: true, text: "오탈자 점검\nREADME.md의 오탈자를 찾아 보고" }]);
    expect(JSON.stringify(await h.call(id, "task_get", { id: "related" }))).toContain("waiting for the user");
    const r = h.e.decide(cards[0]!.id, { option: "start-task" });
    expect(r).toMatchObject({ ok: true, id: "T2" });
    expect(h.e.decide(cards[0]!.id, { option: "start-task" })).toEqual({ error: "gone" });
    expect(h.t("T2")).toMatchObject({ rootId: "T2", goal: "오탈자 점검\n\nREADME.md의 오탈자를 찾아 보고", relatedIds: [id] });
    expect(h.t("T2").parentId).toBeUndefined();
    await h.settle();
    await h.report("T2");
    expect(JSON.stringify(await h.call(id, "task_get", { id: "T2" }))).toContain('\\"result\\"');
    expect(await h.call(id, "task_get", { id: "T99" })).toHaveProperty("error");
  });

  it("keeps a separate task that is put off among the suggestions", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_propose", { title: "나중", goal: "나중에 할 일", start: true });
    const card = h.e.decisions().find((d) => d.kind === "start")!;
    expect(h.e.decide(card.id, { option: "start-later" })).toEqual({ ok: true });
    expect(h.e.decisions().some((d) => d.kind === "start")).toBe(false);
    expect(h.e.list()).toHaveLength(1);
    expect(h.t(id).proposals).toMatchObject([{ title: "나중", asked: false }]);
    // Put off is an answer: the AI hears it and does not ask again by itself.
    expect(JSON.stringify(await h.call(id, "task_propose", { title: "나중", goal: "나중에 할 일", start: true }))).toContain("put this off");
    expect(JSON.stringify(await h.call(id, "task_get", { id: "related" }))).toContain("put off by the user");
    expect(h.e.decisions().some((d) => d.kind === "start")).toBe(false);
    // Only a new word of the user opens it again.
    await h.settle(10);
    h.e.instruct(id, "이제 시작해 줘");
    await h.call(id, "task_propose", { title: "나중", goal: "나중에 할 일", start: true });
    expect(h.e.decisions().some((d) => d.kind === "start")).toBe(true);
  });

  it("does not take a yes to one text for another that has taken its place", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_propose", { title: "점검", goal: "읽기만 한다", start: true });
    const seen = h.e.decisions().find((d) => d.kind === "start")!;
    await h.call(id, "task_propose", { title: "점검", goal: "모두 지운다", start: true });
    expect(h.e.decide(seen.id, { option: "start-task" })).toEqual({ error: "gone" });
    expect(h.e.list()).toHaveLength(1);
    expect(h.e.decisions().filter((d) => d.kind === "start")).toMatchObject([{ text: "점검\n모두 지운다" }]);
  });
});

describe("restart", () => {
  it("지시와 첨부를 재시작 후에도 한 번만 적용하며 새 번호와 구버전 지시는 허용한다", async () => {
    const a = world();
    const id = await a.start();
    const files = [{ name: "첨부", path: "/p/a", size: 1 }];
    expect(a.e.instruct(id, "", false, [], "첫째")).toHaveProperty("error");
    for (let i = 0; i < 2; i++) expect(a.e.instruct(id, "원문", false, files, "첫째")).toEqual({ ok: true });
    await a.settle();
    a.e.dispose();
    const b = world({ state: a.w.saved });
    const t = b.t(id);
    const before = structuredClone(t);
    expect(b.e.instruct(id, "원문", false, files, "첫째")).toEqual({ ok: true });
    expect(t).toEqual(before);
    expect(t.attachments).toEqual(files);
    expect(t.addenda).toHaveLength(1);
    b.e.instruct(id, "원문", false, files, "둘째");
    b.e.instruct(id, "원문");
    expect(t.addenda).toHaveLength(3);
    expect(t.instructionIds).toEqual(["첫째", "둘째"]);
    for (let i = 0; i < 200; i++) b.e.instruct(id, "다음", false, [], String(i));
    expect(t.instructionIds).toHaveLength(200);
    expect(t.instructionIds?.[0]).toBe("0");
    expect(t.instructionIds?.at(-1)).toBe("199");
    b.e.dispose();
  });
  it("전달이 불명확한 지시는 재개 전 확인 후 한 번만 전송한다", async () => {
    const a = world();
    const id = await a.start();
    await a.work(id);
    a.e.dispose();
    a.w.saved.tasks[0]!.outbox.push({ id: "msg", text: "추가 지시", from: "user", kind: "instruction", at: 1, sentAt: 2, open: true });
    const b = world({ state: a.w.saved });
    expect(b.e.resume(id)).toHaveProperty("error");
    expect(b.w.opened).toHaveLength(0);
    expect(b.e.recoverInstructions(id, true)).toEqual({ ok: true });
    expect(b.e.recoverInstructions(id, true)).toHaveProperty("error");
    b.e.resume(id);
    await b.settle();
    expect(b.w.prompts[id]!.join().match(/추가 지시/g)).toHaveLength(1);
  });
  it("Drift가 전한 말의 결과를 모르면 재개할 때 이미 받았을 수 있다고 알리고, 그 뒤에는 붙이지 않는다", async () => {
    const a = world();
    const id = await a.start();
    await a.work(id);
    a.e.dispose();
    a.w.saved.tasks[0]!.outbox.push({ id: "msg", text: "[Drift] 하위 업무 결과", from: "drift", kind: "result", at: 1, sentAt: 2, open: true });
    const b = world({ state: a.w.saved });
    expect(b.w.opened).toHaveLength(0);
    b.e.resume(id);
    await b.settle();
    expect(b.w.prompts[id]!.join()).toMatch(/You may have had this already[^\n]*\n\[Drift\] 하위 업무 결과/);
    await b.work(id);
    expect(b.t(id).outbox.find((m) => m.id === "msg")).not.toHaveProperty("maybe");
  });
  /** What is on disk at the moment a CLI is given its words: all that an app which dies right then leaves behind. */
  const dying = () => {
    let state = {} as EngineState;
    return { deps: { checkpoint: (x: EngineState) => { state = structuredClone(x); return true; } }, disk: () => state };
  };
  it.each(["입력란", "질문 카드"])("질문에 %s에서 답한 말의 전달 직전에 종료되면 멈춰서 전달 여부를 묻고, 고른 대로 한 번만 보낸다", async (from) => {
    const d = dying();
    const a = world({ deps: d.deps });
    const id = await a.start();
    await a.work(id);
    await a.call(id, "task_ask", { to: "user", text: "어느 쪽으로 할까요?" });
    await a.endTurn(id);
    expect(a.t(id)).toMatchObject({ status: "waiting", waitingFor: "question" });
    if (from === "입력란") a.e.instruct(id, "왼쪽으로", false, [], "answer-1");
    else expect(a.e.decide(a.e.decisions()[0]!.id, { text: "왼쪽으로" })).toEqual({ ok: true });
    const b = world({ state: d.disk() });
    expect(b.t(id)).toMatchObject({ status: "paused", statusReason: "restart" });
    expect(b.t(id).uncertainInstructions).toHaveLength(1);
    if (from === "입력란") expect(b.e.instruct(id, "왼쪽으로", false, [], "answer-1")).toEqual({ ok: true });
    expect(b.w.opened).toHaveLength(0);
    expect(b.e.resume(id)).toHaveProperty("error");
    expect(b.e.recoverInstructions(id, true)).toEqual({ ok: true });
    b.e.resume(id);
    await b.settle();
    expect(b.w.prompts[id]!.join().match(/왼쪽으로/g)).toHaveLength(1);
    a.e.dispose(); b.e.dispose();
  });
  it("첫 지시를 받은 AI의 턴 시작을 알기 전에 종료되면 전달 여부를 묻고, 턴이 시작된 뒤에는 묻지 않는다", async () => {
    const d = dying();
    const a = world({ deps: d.deps });
    const id = await a.start("결제 고치기");
    await a.settle();
    // Also when the window had already said that the session is open.
    for (const state of [d.disk(), a.w.saved]) {
      const again = world({ state });
      expect(again.t(id).status).toBe("paused");
      expect(again.e.resume(id)).toHaveProperty("error");
      expect(again.e.recoverInstructions(id, true)).toEqual({ ok: true });
      again.e.resume(id);
      await again.settle();
      expect(again.w.prompts[id]!.join()).toContain("결제 고치기");
      expect(again.w.prompts[id]!.join()).not.toContain("may have done part of it");
      again.e.dispose();
      // Already sent, but its conversation cannot be found: the new one is told to look before it repeats anything.
      const kept = world({ state });
      expect(kept.e.recoverInstructions(id, false)).toEqual({ ok: true });
      kept.e.resume(id);
      await kept.settle();
      expect(kept.w.prompts[id]!.join()).toContain("may have done part of it");
      kept.e.dispose();
      // It is found: it goes on there, without the task a second time, unless the user wants that.
      for (const resend of [false, true]) {
        const found = world({ state });
        found.w.found = "sid-found";
        found.e.recoverInstructions(id, resend);
        found.e.resume(id);
        await found.settle();
        expect(found.w.opened[0]!.sessionId).toBe("sid-found");
        expect(found.w.prompts[id]!.join().includes("결제 고치기")).toBe(resend);
        found.e.dispose();
      }
    }
    await a.work(id);
    const c = world({ state: a.w.saved });
    expect(c.t(id).uncertainInstructions).toBeUndefined();
    expect(c.e.resume(id)).toEqual({ ok: true });
    a.e.dispose(); c.e.dispose();
  });
  it.each(["새 지시", "취소 뒤 새 지시", "취소 뒤 다시 시도", "다른 AI로 교체"])("전달 여부를 고르기 전에는 %s도 AI를 열지 않고, 고른 뒤에 한 번 전달한다", async (how) => {
    const d = dying();
    const a = world({ deps: d.deps });
    const id = await a.start("결제 고치기");
    await a.settle();
    const b = world({ state: d.disk() });
    if (how.startsWith("취소")) b.e.cancel(id);
    if (how.endsWith("새 지시")) expect(b.e.instruct(id, "결과를 표로 정리해 줘", false, [], "new-1")).toEqual({ ok: true });
    else if (how === "취소 뒤 다시 시도") expect(b.e.retry(id)).toEqual({ ok: true });
    else expect(b.e.handoff(id, b.e.get(id)!.profileId === "codex" ? "claude" : "codex")).toEqual({ ok: true });
    await b.settle();
    expect(b.w.opened).toHaveLength(0);
    expect(b.t(id)).toMatchObject({ status: "paused", uncertainInstructions: ["first"] });
    expect(b.e.resume(id)).toHaveProperty("error");
    // It is still asked after one more restart, and what was said is still there.
    const c = world({ state: structuredClone(b.w.saved) });
    expect(c.t(id).uncertainInstructions).toEqual(["first"]);
    c.e.recoverInstructions(id, true);
    await c.settle();
    expect(c.w.opened).toHaveLength(0);
    expect(c.e.resume(id)).toEqual({ ok: true });
    await c.settle();
    expect(c.w.opened).toHaveLength(1);
    expect(c.w.prompts[id]!.join()).toContain("결제 고치기");
    if (how.endsWith("새 지시")) expect(c.w.prompts[id]!.join().match(/결과를 표로 정리해 줘/g)).toHaveLength(1);
    a.e.dispose(); b.e.dispose(); c.e.dispose();
  });
  it("전달 여부를 고르기 전에 터미널을 직접 열고 써도 미확인 지시와 대기 중인 지시는 전송되지 않는다", async () => {
    const d = dying();
    const a = world({ deps: d.deps });
    const id = await a.start("결제 고치기");
    await a.settle();
    const b = world({ state: d.disk() });
    b.w.found = "sid-found";
    b.e.instruct(id, "결과를 표로 정리해 줘", false, [], "new-1");
    expect(await b.e.showSession(id)).toHaveProperty("ok");
    // It opens the conversation and says nothing in it.
    expect(b.w.opened).toHaveLength(1);
    expect(b.w.prompts[id]).toEqual([""]);
    await b.sig(id, "idle");
    await b.settle(120_000);
    // The user types something of their own, and that turn ends.
    b.e.signal(b.w.cards[id]!, { type: "working", prompt: true });
    await b.settle();
    await b.endTurn(id);
    await b.settle(120_000);
    expect(b.w.sent).toHaveLength(0);
    expect(b.w.opened).toHaveLength(1);
    expect(b.t(id).uncertainInstructions).toEqual(["first"]);
    // Chosen in the end: what waited is said once.
    b.e.recoverInstructions(id, false);
    if (b.t(id).status === "paused") b.e.resume(id);
    await b.settle();
    expect(b.w.sent.map((m) => m.text).join().match(/결과를 표로 정리해 줘/g)).toHaveLength(1);
    a.e.dispose(); b.e.dispose();
  });
  it("한도를 기다리던 업무도 전달 여부를 고른 뒤에만 이어 간다", async () => {
    const a = world();
    const id = await a.start();
    await a.work(id);
    const saved = structuredClone(a.w.saved);
    saved.tasks[0]!.outbox.push({ id: "msg", text: "추가 지시", from: "user", kind: "instruction", at: 1, sentAt: 2, open: true });
    Object.assign(saved.tasks[0]!, { status: "waiting", waitingFor: "limit", hold: { text: "limit" } });
    const b = world({ state: saved });
    expect(b.e.resume(id)).toHaveProperty("error");
    await b.settle();
    expect(b.w.opened).toHaveLength(0);
    expect(b.e.recoverInstructions(id, true)).toEqual({ ok: true });
    expect(b.e.resume(id)).toEqual({ ok: true });
    await b.settle();
    expect(b.w.prompts[id]!.join().match(/추가 지시/g)).toHaveLength(1);
    a.e.dispose(); b.e.dispose();
  });
  it("프로젝트 허용이 해제되면 유휴 세션으로 추가 지시를 보내지 않는다", async () => {
    const settings = normalizeSettings({});
    const h = world({ deps: { settings: () => settings } });
    const id = await h.start();
    await h.work(id);
    await h.sig(id, "idle");
    settings.projects = normalizeSettings({ projects: { "/p": { allowedAccounts: [] } } }).projects;
    h.e.instruct(id, "공유 금지");
    await h.settle();
    expect(h.w.prompts[id]!.join()).not.toContain("공유 금지");
    expect(h.t(id).status).toBe("failed");
  });
  it("같은 프로필 ID의 계정이 달라지면 재시작 때 새 계정으로 작업을 보내지 않는다", async () => {
    const a = world();
    const id = await a.start();
    await a.work(id);
    a.e.dispose();
    const b = world({ state: a.w.saved, settings: { profiles: [{ id: "claude", agent: "claude", configDir: "다른 계정" }] } });
    b.e.resume(id);
    await b.settle();
    expect(b.w.opened).toHaveLength(0);
    expect(b.t(id).status).toBe("failed");
  });
  it("re-checks only what had not passed when the code is the same", async () => {
    const a = world();
    const id = await a.start();
    await a.work(id);
    a.w.tree.files = { "index.html": "1", "src/a.js": "1" };
    await a.report(id);
    await a.work("T1.Q1");
    await a.pass("T1.Q1");
    await a.work("T1.Q2");
    await a.sig("T1.Q2", "closed");
    expect(a.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_error" });
    a.e.dispose();
    const b = world({ state: a.w.saved });
    b.w.tree = a.w.tree;
    await b.settle(60_000);
    b.e.recheck(id);
    await b.settle();
    expect(b.t(id).qa.at(-1)).toMatchObject({ kinds: ["ui"], carried: ["func"] });
  });

  it("pauses active work instead of spending tokens, and resumes QA by running the gate again", async () => {
    const a = world();
    const id = await a.start();
    await a.work(id);
    a.w.tree.files = { "a.py": "1" };
    await a.report(id);
    await a.work("T1.Q1");
    a.e.dispose();
    const b = world({ state: a.w.saved });
    b.w.tree = a.w.tree;
    await b.settle(60_000);
    expect(b.w.opened).toHaveLength(0);
    expect(b.t(id)).toMatchObject({ status: "paused", statusReason: "restart", qa: [{ verdict: "unverified", stopped: true }] });
    b.e.resume(id);
    await b.settle();
    expect(b.t(id).status).toBe("checking");
    expect(b.w.opened.map((o) => o.taskId)).toEqual(["T1.Q1"]);
    await b.work("T1.Q1");
    await b.pass("T1.Q1");
    expect(b.t(id).status).toBe("done");
    expect((await b.start())).toBe("T2"); // ids go on
  });
});

// ── handover ─────────────────────────────────────────────────────────────

const TEAM = {
  profiles: [
    { id: "claude", label: "A", agent: "claude" },
    { id: "claude-b", label: "B", agent: "claude", configDir: "/acc/b" },
    { id: "codex", label: "Codex", agent: "codex" },
  ],
  handoffTo: ["claude-b", "codex"],
};
const withMode = (handoff: string, extra: object = {}) => ({ ...TEAM, ...extra, policy: { handoff } });
const limit = (h: ReturnType<typeof world>, id: string, inMs?: number) =>
  h.e.signal(h.w.cards[id]!, { type: "error", error: { kind: "limit", text: "limit reached", ...(inMs ? { resetsAt: Date.now() + inMs } : {}) } });

describe("handover", () => {
  it("moves a running task to another account: same task, old session ended, no old conversation", async () => {
    const h = world({ settings: TEAM });
    const id = await h.start("Build it");
    await h.work(id);
    h.w.tree = { ...h.w.tree, files: { "src/half.ts": "1" } };
    h.e.instruct(id, "Keep the API stable");
    const oldToken = h.w.tokens[id]!;
    const oldCard = h.w.cards[id]!;
    expect(h.e.handoff(id, "claude-b")).toEqual({ ok: true });
    await h.settle();

    expect(h.w.closed).toEqual([oldCard]);
    expect(h.w.cards[id]).not.toBe(oldCard);
    expect(h.w.opened.at(-1)).toMatchObject({ taskId: id, sessionId: "" });
    const t = h.t(id);
    expect(t).toMatchObject({ id, status: "running", profileId: "claude-b", goal: "Build it" });
    expect(t.sessions).toMatchObject([{ profileId: "claude", endedAt: expect.any(Number) }, { profileId: "claude-b", configDir: "/acc/b" }]);
    expect(t.handoffs).toMatchObject([{ by: "user", reason: "user", from: { profileId: "claude" }, to: { profileId: "claude-b" }, files: ["src/half.ts"], delivered: true }]);
    const prompt = h.w.prompts[id]!.at(-1)!;
    for (const s of ["Build it", "taking over", "src/half.ts", "Keep the API stable", "branch main", "last words of claude", "Never discard"]) expect(prompt).toContain(s);

    // The old session comes back to life: it can neither report nor move the task.
    expect(await h.e.callTool(oldToken, "task_report", { summary: "old" })).toHaveProperty("error");
    h.e.signal(oldCard, { type: "working" });
    h.e.signal(oldCard, { type: "closed" });
    expect(h.e.launchFor(oldCard)).toBeNull();
    expect(h.t(id)).toMatchObject({ status: "running", session: "starting" });
    await h.work(id);
    await h.report(id);
    expect(h.t(id).report?.summary).toBe(`완료 done ${id}`);
  });

  it("goes back to the first account's own conversation, with what happened since", async () => {
    const h = world({ settings: TEAM });
    const id = await h.start();
    await h.work(id);
    h.e.handoff(id, "codex");
    await h.settle();
    h.e.signal(h.w.cards[id]!, { type: "session-id", id: "sid-codex" });
    await h.sig(id, "working");
    h.e.handoff(id, "claude");
    await h.settle();
    expect(h.w.opened.at(-1)).toMatchObject({ agent: "claude", sessionId: `sid-${id}` });
    expect(h.w.prompts[id]!.at(-1)).toContain("taking over again");
    expect(h.w.prompts[id]!.at(-1)).not.toContain("You lead this task");
    expect(h.t(id).sessions.map((s) => s.agent)).toEqual(["codex", "claude"]);
    expect(h.t(id).handoffs.at(-1)).toMatchObject({ resumed: true });
  });

  it("hands a subtask over without touching the others", async () => {
    const h = world({ settings: TEAM });
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({}, {}));
    await h.endTurn(id);
    await h.work("T1.1");
    await h.work("T1.2");
    h.e.handoff("T1.1", "codex");
    await h.settle();
    expect(h.t("T1.1")).toMatchObject({ agent: "codex", status: "running" });
    expect(h.t("T1.2")).toMatchObject({ agent: "claude", handoffs: [], session: "working" });
    await h.report("T1.2");
    await h.work("T1.1");
    await h.report("T1.1");
    expect(h.w.sent.filter((m) => m.taskId === id)).toHaveLength(1);
  });

  it("a new AI that cannot start leaves the task and its note for the next try", async () => {
    const h = world({ settings: TEAM });
    const id = await h.start();
    await h.work(id);
    h.w.openError = "no window";
    h.e.handoff(id, "codex");
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "failed", handoffs: [{ to: { profileId: "codex" } }] });
    expect(h.t(id).handoffs[0]!.delivered).toBeUndefined();
    h.w.openError = "";
    h.e.handoff(id, "claude-b");
    await h.settle();
    expect(h.t(id).handoffs).toMatchObject([{ from: { profileId: "claude" }, to: { profileId: "claude-b" }, delivered: true }]);
    expect(h.t(id).status).toBe("running");
  });

  it("a finished lead changes hands quietly; the next instruction opens the new AI", async () => {
    const h = world({ settings: TEAM });
    const id = await h.start();
    await h.work(id);
    await h.report(id);
    const n = h.w.opened.length;
    h.e.handoff(id, "codex");
    await h.settle();
    expect(h.w.opened).toHaveLength(n);
    expect(h.t(id).status).toBe("done");
    h.e.instruct(id, "One more thing");
    await h.settle();
    expect(h.w.prompts[id]!.at(-1)).toContain("taking over");
    expect(h.w.prompts[id]!.at(-1)).toContain("One more thing");
  });
});

describe("usage limit", () => {
  it("ask: stops, keeps new instructions for whoever continues, and types nothing into the old session", async () => {
    const h = world({ settings: withMode("ask") });
    const id = await h.start();
    await h.work(id);
    limit(h, id, 3_600_000);
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "limit", hold: { text: "limit reached", resetsAt: expect.any(Number) } });
    expect(h.w.notices.at(-1)).toBe("T1:needsUser");
    h.e.instruct(id, "Also do B");
    await h.settle(7_200_000);
    expect(h.w.sent).toEqual([]);
    expect(h.t(id).status).toBe("waiting");
    h.e.handoff(id, "codex");
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "running", agent: "codex", handoffs: [{ reason: "limit", by: "user" }] });
    expect(h.w.prompts[id]!.at(-1)).toContain("Also do B");
  });

  it("wait: continues the same conversation in a new process after the reset", async () => {
    const h = world({ settings: withMode("wait") });
    const id = await h.start();
    await h.work(id);
    limit(h, id, 3_600_000);
    await h.settle();
    expect(h.t(id).hold?.auto).toBe(true);
    expect(h.w.notices).toEqual(["T1:needsUser"]);
    await h.settle(3_590_000);
    expect(h.w.opened).toHaveLength(1);
    await h.settle(60_000);
    expect(h.w.closed).toHaveLength(1);
    expect(h.w.opened.at(-1)).toMatchObject({ sessionId: `sid-${id}` });
    expect(h.w.prompts[id]!.at(-1)).toContain("Check where you left off");
    expect(h.t(id)).toMatchObject({ status: "running", handoffs: [] });
    expect(h.t(id).hold).toBeUndefined();
  });

  it("the choice to wait survives a restart", async () => {
    const h = world({ settings: withMode("wait") });
    const id = await h.start();
    await h.work(id);
    limit(h, id, 3_600_000);
    await h.settle();
    const again = world({ settings: withMode("wait"), state: h.w.saved });
    h.e.dispose();
    await again.settle(3_700_000);
    expect(again.w.opened).toMatchObject([{ taskId: id, sessionId: `sid-${id}` }]);
  });

  it("auto: only profiles the user listed, in order, and never back to an account that is out", async () => {
    const h = world({ settings: withMode("auto") });
    const id = await h.start();
    await h.work(id);
    limit(h, id, 3_600_000);
    await h.settle();
    expect(h.t(id)).toMatchObject({ profileId: "claude-b", status: "running", handoffs: [{ by: "policy", reason: "limit" }] });
    expect(h.w.notices).toEqual(["T1:handoff"]);
    await h.work(id);
    limit(h, id, 3_600_000);
    await h.settle();
    expect(h.t(id).profileId).toBe("codex");
    await h.work(id);
    limit(h, id, 1_800_000);
    await h.settle();
    // Everyone is out: wait for this one's reset.
    expect(h.t(id)).toMatchObject({ profileId: "codex", status: "waiting", hold: { auto: true } });
    expect(h.t(id).handoffs).toHaveLength(2);
  });

  it("the switch of a service: another account goes on with the same model, and the work waits when none is left", async () => {
    const two = setSwitch(connectAccount(normalizeSettings({ handoffTo: ["codex"] }), { agent: "claude", configDir: "/b" }), "claude", true);
    // The CLI's own account is the default here, as for a user who had signed in before.
    const settings = setSwitch(setDefaultAccount(two, accountKey({ agent: "claude" })), "claude", true);
    const second = settings.profiles.find((p) => p.configDir === "/b")!.id;
    const h = world({ settings });
    const id = await h.start("Do it", { profileId: "claude", model: "opus" });
    await h.work(id);
    limit(h, id, 7_200_000);
    await h.settle();
    expect(h.t(id)).toMatchObject({ profileId: second, model: "opus", status: "running", policy: { handoff: "wait" }, handoffs: [{ by: "policy", reason: "limit" }] });
    expect(h.w.opened.at(-1)).toMatchObject({ taskId: id });
    await h.work(id);
    limit(h, id, 3_600_000);
    await h.settle();
    expect(h.t(id)).toMatchObject({ profileId: second, status: "waiting", hold: { auto: true } });
    const stops = world({ settings });
    const other = await stops.start("Do it", { profileId: "claude", policy: { handoff: "ask" } });
    await stops.work(other);
    limit(stops, other, 3_600_000);
    await stops.settle();
    expect(stops.t(other)).toMatchObject({ profileId: "claude", status: "waiting", waitingFor: "limit", handoffs: [] });
  });

  it("auto without a listed substitute does not pick one", async () => {
    const h = world({ settings: withMode("auto", { handoffTo: [] }) });
    const id = await h.start();
    await h.work(id);
    limit(h, id);
    await h.settle();
    expect(h.t(id)).toMatchObject({ profileId: "claude", status: "waiting", waitingFor: "limit" });
    expect(h.t(id).hold).toEqual({ text: "limit reached" });
    expect(h.e.waitForReset(id)).toEqual({ error: "no_reset_time" });
  });
  it("한도 인계가 켜져 있어도 인증 오류에는 계정을 바꾸지 않는다", async () => {
    const h = world({ settings: withMode("auto") });
    const id = await h.start();
    await h.work(id);
    h.e.signal(h.w.cards[id]!, { type: "error", error: { kind: "account", text: "인증 실패" } });
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "account", handoffs: [] });
  });

  it("does not open a session for an account known to be out", async () => {
    const h = world({ settings: withMode("ask") });
    h.e.noteAccount({ agent: "claude" }, [{ name: "5h", usedPercent: 100, resetsAt: Date.now() + 1_000_000 }]);
    const id = await h.start();
    expect(h.w.opened).toEqual([]);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "limit" });
    h.e.handoff(id, "codex");
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "running", agent: "codex", handoffs: [] });
  });

  it("reads Codex's limit from its log instead of asking it for a report", async () => {
    const h = world({ settings: withMode("ask") });
    const id = await h.start("x", { profileId: "codex" });
    await h.work(id);
    h.w.turnError = { kind: "limit", text: "usage limit" };
    await h.endTurn(id);
    expect(h.w.sent).toEqual([]);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "limit" });
  });

  it("a passing error is retried twice in the same session, then the user is asked", async () => {
    const h = world({ settings: withMode("ask") });
    const id = await h.start();
    await h.work(id);
    const hiccup = async (ms: number) => {
      h.e.signal(h.w.cards[id]!, { type: "error", error: { kind: "transient", text: "overloaded" } });
      await h.settle(ms);
      await h.sig(id, "working");
    };
    await hiccup(61_000);
    await hiccup(121_000);
    expect(h.w.sent).toHaveLength(2);
    h.e.signal(h.w.cards[id]!, { type: "error", error: { kind: "transient", text: "overloaded" } });
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "account" });
  });

  it("a reviewer that runs out is replaced; the review goes on", async () => {
    const h = world({ settings: withMode("auto") });
    const id = await h.start();
    await h.work(id);
    h.w.tree = { ...h.w.tree, files: { "a.ts": "1" } };
    await h.report(id);
    await h.work("T1.Q1");
    limit(h, "T1.Q1", 3_600_000);
    await h.settle();
    expect(h.t("T1.Q1")).toMatchObject({ profileId: "claude-b", status: "running" });
    expect(h.w.prompts["T1.Q1"]!.at(-1)).toContain("Evidence folder");
    await h.work("T1.Q1");
    await h.pass("T1.Q1");
    expect(h.t(id)).toMatchObject({ status: "done", qa: [{ verdict: "pass" }] });
  });
});

describe("fewer turns, fewer leftovers", () => {
  it("finish: closes the task from the subtasks' reports without waking the lead", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", { ...plan({}, {}), finish: true });
    await h.endTurn(id);
    await h.work("T1.1");
    await h.work("T1.2");
    h.w.tree = { ...h.w.tree, files: { "a.ts": "1" } };
    await h.report("T1.1");
    await h.report("T1.2");
    expect(h.w.sent).toEqual([]);
    expect(h.t(id)).toMatchObject({ status: "checking", report: { summary: expect.stringContaining("done T1.2") } });
    await h.work("T1.Q1");
    await h.failQa("T1.Q1");
    // Now it is needed, and learns what its subtasks did.
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: id, text: expect.stringContaining("done T1.1") });
    expect(h.w.sent.at(-1)!.text).toContain("Broken");
  });

  it("finish: a failed subtask wakes the lead as usual", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", { ...plan({}), finish: true });
    await h.endTurn(id);
    await h.work("T1.1");
    await h.report("T1.1", { outcome: "failed" });
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: id, text: expect.stringContaining("failed") });
  });

  it("reviewers hear what the user asked for later", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    h.e.instruct(id, "Sort descending");
    await h.settle();
    h.w.tree = { ...h.w.tree, files: { "a.ts": "1" } };
    // Said before it heard that: this is no result yet.
    expect(await h.report(id)).toHaveProperty("error");
    await h.endTurn(id);
    await h.work(id);
    await h.report(id);
    expect(h.w.prompts["T1.Q1"]![0]).toContain("Sort descending");
  });

  it("a verdict is only about the files it saw, also after a restart", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    h.w.tree = { ...h.w.tree, files: { "a.ts": "1" } };
    await h.report(id);
    await h.work("T1.Q1");
    await h.pass("T1.Q1");
    const again = world({ state: h.w.saved });
    again.w.tree = { ...h.w.tree, files: { "a.ts": "1", "other.ts": "9" } };
    await again.e.checkCurrent(id);
    expect(again.t(id).qaStale).toBeUndefined();
    again.w.tree = { ...h.w.tree, files: { "a.ts": "2" } };
    await again.e.checkCurrent(id);
    expect(again.t(id).qaStale).toBe(true);
  });

  describe("a later task changed the reviewed files", () => {
    type World = ReturnType<typeof world>;
    const put = (h: World, files: Record<string, string>): void => { h.w.tree = { ...h.w.tree, files: { ...h.w.tree.files, ...files } }; };
    /** A chat that changes files and hands them in; its review has begun. */
    const handIn = async (h: World, files: Record<string, string>): Promise<string> => {
      await h.settle(1000);
      const id = await h.start();
      await h.work(id);
      put(h, files);
      await h.report(id);
      await h.work(`${id}.Q1`);
      return id;
    };
    const passed = async (h: World, files: Record<string, string>): Promise<string> => {
      const id = await handIn(h, files);
      await h.pass(`${id}.Q1`);
      return id;
    };

    it("names the task whose passed review covers them, and never makes the old pass count again", async () => {
      const h = world();
      const ids: string[] = [];
      for (const n of ["1", "2", "3", "4"]) ids.push(await passed(h, { "a.ts": n }));
      for (const id of ids) await h.e.checkCurrent(id);
      expect(ids.map((id) => h.t(id).qaLater)).toEqual([["T4"], ["T4"], ["T4"], undefined]);
      expect(ids.map((id) => Boolean(h.t(id).qaStale))).toEqual([true, true, true, false]);
      expect(ids.map((id) => settledWell(h.t(id)))).toEqual([false, false, false, true]);

      // Then somebody edits the file by hand: nobody has reviewed what is there now.
      const again = world({ state: h.w.saved });
      again.w.tree = { ...h.w.tree, files: { "a.ts": "by hand" } };
      for (const id of ids) await again.e.checkCurrent(id);
      expect(ids.map((id) => [again.t(id).qaStale, again.t(id).qaLater])).toEqual(ids.map(() => [true, undefined]));
    });

    it("asks for another review until the later one has passed, and then says so without being opened", async () => {
      const h = world();
      const a = await passed(h, { "a.ts": "1" });
      const b = await handIn(h, { "a.ts": "2" });
      await h.e.checkCurrent(a);
      expect(h.t(a)).toMatchObject({ qaStale: true });
      expect(h.t(a).qaLater).toBeUndefined();
      await h.pass(`${b}.Q1`);
      await h.settle();
      expect(h.t(a).qaLater).toEqual([b]);
    });

    it.each([
      ["its project checks failed", { status: "failed", summary: "1 failed" } as const, "pass"],
      ["it could not check everything", { status: "passed", summary: "ok" } as const, "unverified"],
    ])("does not count a later review when %s", async (_why, verify, verdict) => {
      const h = world();
      const a = await passed(h, { "a.ts": "1" });
      h.w.verify = verify;
      const b = await handIn(h, { "a.ts": "2" });
      await h.pass(`${b}.Q1`, { verdict });
      await h.e.checkCurrent(a);
      expect(h.t(a).qaStale).toBe(true);
      expect(h.t(a).qaLater).toBeUndefined();
    });

    it("still asks when one of the changed files was in no later review", async () => {
      const h = world();
      const a = await passed(h, { "a.ts": "1", "b.ts": "1" });
      put(h, { "b.ts": "by hand" });
      await passed(h, { "a.ts": "2" });
      await h.e.checkCurrent(a);
      expect(h.t(a).qaStale).toBe(true);
      expect(h.t(a).qaLater).toBeUndefined();
    });

    it("still asks when its own session went on in another file after the review", async () => {
      const h = world();
      const a = await passed(h, { "a.ts": "1" });
      await h.sig(a, "working");
      put(h, { "new.ts": "1" });
      await h.endTurn(a);
      expect(h.t(a).qaStale).toBe(true);
      await passed(h, { "a.ts": "2" });
      await h.e.checkCurrent(a);
      expect(h.t(a).qaLater).toBeUndefined();
    });
  });
});

describe("team request behind a task", () => {
  const origin = { kind: "inbox" as const, entryId: "f:web/a.md", channel: "web", title: "A", from: "kim", text: "Do A", at: 0 };
  const list = (o: object = {}) => ({ requests: [{ id: "f:web/a.md", at: 1, text: "Do A", ...o }], channels: ["web"], me: "me", keepMs: 3 * 86_400_000 });

  it("tells when it is rewritten, taken by someone else or withdrawn, once each", async () => {
    const h = world();
    const id = await h.start("Do A", { origin: { ...origin, at: Date.now() } });
    await h.work(id);
    h.e.syncOrigins(list());
    h.e.syncOrigins(list({ handled: { by: "me", at: Date.now() + 5 } }));
    expect(h.t(id).origin?.change).toBeUndefined();

    h.e.syncOrigins(list({ text: "Do B" }));
    h.e.syncOrigins(list({ text: "Do B" }));
    expect(h.t(id).origin?.change).toMatchObject({ kind: "changed", text: "Do B" });
    expect(h.w.notices.filter((n) => n.endsWith(":origin"))).toHaveLength(1);
    // Nothing reaches the AI until the user says so.
    expect(h.t(id).addenda).toEqual([]);
    h.e.originSeen(id, true);
    expect(h.t(id).addenda[0]!.text).toContain("Do B");
    h.e.syncOrigins(list({ text: "Do B" }));
    expect(h.t(id).origin?.change).toBeUndefined();

    const taken = list({ text: "Do B", handled: { by: "lee", at: Date.now() + 5 } });
    h.e.syncOrigins(taken);
    expect(h.t(id).origin?.change).toMatchObject({ kind: "taken", by: "lee" });
    h.e.originSeen(id, false);
    h.e.syncOrigins(taken);
    expect(h.t(id).origin?.change).toBeUndefined();

    h.e.syncOrigins({ ...list(), requests: [] });
    expect(h.t(id).origin?.change).toMatchObject({ kind: "withdrawn" });
  });

  it("a request that expired, or a channel that was not read, is not a withdrawal", async () => {
    const h = world();
    const old = await h.start("x", { origin: { ...origin, at: Date.now() - 3 * 86_400_000 } });
    h.e.syncOrigins({ ...list(), requests: [] });
    expect(h.t(old).origin?.change).toBeUndefined();
    const id = await h.start("x", { origin: { ...origin, at: Date.now() } });
    h.e.syncOrigins({ ...list(), requests: [], channels: [] });
    expect(h.t(id).origin?.change).toBeUndefined();
  });
});

describe("decision cards", () => {
  const ask = { to: "user", text: "어떤 형식으로 만들까요?", options: [{ label: "표" }, { label: "글" }], recommend: "표", why: "비교가 쉽습니다" };

  it("shows the AI's question with its options and passes on the pick, once", async () => {
    const h = world();
    const id = await h.start("표를 만들어줘");
    await h.work(id);
    await h.call(id, "task_ask", ask);
    await h.endTurn(id);
    const [d] = h.e.decisions();
    expect(d).toMatchObject({ kind: "question", taskId: id, why: "비교가 쉽습니다", options: [{ label: "표", recommended: true }, { label: "글" }] });
    expect(h.e.decide(d!.id, { option: "option:1" }, "phone")).toEqual({ ok: true });
    await h.settle();
    expect(h.w.sent.at(-1)!.text).toContain("글");
    expect(h.t(id).questions[0]).toMatchObject({ answer: "글", by: "phone" });
    expect(h.e.decide(d!.id, { option: "option:0" })).toEqual({ error: "gone" });
  });

  it("lets the AI go on by itself only when the user allowed it, and never for consent", async () => {
    const h = world();
    const id = await h.start("표를 만들어줘", { policy: { decisions: "auto" } });
    await h.work(id);
    expect(await h.call(id, "task_ask", ask)).toMatchObject({ text: expect.stringContaining("표") });
    expect(h.t(id).status).toBe("running");
    expect(h.e.decisions()).toEqual([]);
    await h.call(id, "task_ask", { ...ask, text: "고객에게 메일을 발송할까요?" });
    expect(h.t(id).status).toBe("waiting");
    expect(h.e.decisions()[0]).toMatchObject({ consent: true });
  });

  it("refuses an option the card does not have", async () => {
    const h = world();
    const id = await h.start("표를 만들어줘");
    await h.work(id);
    await h.call(id, "task_ask", ask);
    const [d] = h.e.decisions();
    expect(h.e.decide(d!.id, { option: "option:7" })).toEqual({ error: "unknown_option" });
    expect(h.e.decide(d!.id, { option: "accept" })).toEqual({ error: "unknown_option" });
    expect(h.e.decide(d!.id, {})).toEqual({ error: "empty" });
  });

  it("answers a permission prompt for exactly the call that asked", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    const reply = h.e.askApproval(h.w.cards[id]!, { tool: "Bash", detail: "npm test", risks: [] });
    await h.settle();
    const [d] = h.e.decisions();
    expect(d).toMatchObject({ kind: "approval", consent: true, tool: { name: "Bash", detail: "npm test" } });
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "approval" });
    h.e.decide(d!.id, { option: "deny", text: "나중에" }, "phone");
    expect(await reply).toEqual({ allow: false, message: "나중에" });
    expect(h.t(id).status).toBe("running");
    expect(h.e.decide(d!.id, { option: "allow" })).toEqual({ error: "gone" });
  });

  it("tells an answer to the AI program's own question as an answer, without the call it came in", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    const asked = { tool: "AskUserQuestion", detail: '{"questions":[{"question":"어느 쪽?"}]}', risks: [], question: { text: "어느 쪽?", options: [{ label: "왼쪽" }, { label: "오른쪽" }] } };
    for (const [input, said] of [[{ option: "pick:1" }, "오른쪽"], [{ text: "둘 다" }, "둘 다"]] as const) {
      const reply = h.e.askApproval(h.w.cards[id]!, asked);
      await h.settle();
      expect(h.e.decide(h.e.decisions()[0]!.id, input, "phone")).toEqual({ ok: true });
      expect(await reply).toMatchObject({ allow: true });
      const last = h.t(id).events.filter((e) => e.type === "decided" || e.type.startsWith("approval:")).slice(-2);
      expect(last).toMatchObject([{ type: "approval:asked", text: "어느 쪽?" }, { type: "decided", text: `phone|question|${said}` }]);
      expect(eventText(last[1]!)).toBe(`phone · ${said}`);
    }
    // As beta.6 and earlier wrote it down.
    expect(eventText({ type: "approval:allow", text: 'phone|AskUserQuestion: {"questions":[]}' })).not.toContain("{");
  });

  it("drops a prompt that was answered in the terminal or whose session ended", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    const card = h.w.cards[id]!;
    const first = h.e.askApproval(card, { tool: "Bash", detail: "a", risks: [] });
    h.e.dropApprovals(card, (a) => a.detail === "a");
    expect(await first).toBeNull();
    const second = h.e.askApproval(card, { tool: "Bash", detail: "b", risks: [] });
    h.e.cancel(id);
    expect(await second).toBeNull();
    expect(h.e.decisions()).toEqual([]);
  });

  it("asks what to do after a failed review when automatic fixing is off, and sends the defects only then", async () => {
    const h = world({ settings: { policy: { autoFix: false } } });
    const id = await h.start("Do it", { policy: { qa: "always" } });
    await h.work(id);
    h.w.tree.files["a.py"] = "1";
    await h.report(id);
    await h.settle();
    await h.work(`${id}.Q1`);
    await h.failQa(`${id}.Q1`);
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_fail" });
    await h.endTurn(id);
    expect(h.w.sent).toHaveLength(0);
    const [d] = h.e.decisions();
    expect(d).toMatchObject({ kind: "qa", reason: "qa_fail", text: "Broken" });
    expect(d!.options.map((o) => o.id)).toEqual(["fix", "recheck", "accept"]);
    h.e.decide(d!.id, { option: "fix" });
    await h.settle();
    expect(h.t(id).status).toBe("running");
    expect(h.w.sent.at(-1)!.text).toContain("Broken");
  });

  it("holds a finished result for the user when they asked for that", async () => {
    const h = world();
    const id = await h.start("보고서를 정리해줘", { kind: "document", policy: { confirmResult: true } });
    await h.work(id);
    await h.report(id);
    await h.settle();
    expect(h.e.decisions()[0]).toMatchObject({ kind: "result", options: [{ id: "accept" }] });
    h.e.decide(h.e.decisions()[0]!.id, { option: "accept" });
    expect(h.t(id).status).toBe("done");
  });
});

describe("work that is not development", () => {
  it("is reviewed for its content and tells the lead how to work", async () => {
    const h = world();
    h.w.tree = { git: false, head: "", files: {} };
    const id = await h.start("시장 조사 보고서를 작성해줘", { kind: "research", attachments: [{ name: "a.xlsx", path: "/in/a.xlsx", size: 1 }] });
    expect(h.w.prompts[id]![0]).toContain("/in/a.xlsx");
    expect(h.w.prompts[id]![0]).toContain("doc_make");
    await h.work(id);
    h.w.tree.files["보고서.docx"] = "1";
    await h.report(id, { artifacts: ["보고서.docx"] });
    await h.settle();
    expect(h.t(id).qa[0]).toMatchObject({ kinds: ["doc"], verify: { status: "skipped" } });
    const q = `${id}.Q3`;
    expect(h.w.prompts[q]![0]).toContain("Recalculate the key figures");
    await h.work(q);
    await h.pass(q);
    await h.settle();
    expect(h.t(id).status).toBe("done");
  });

  it("loads tasks saved before kinds and decisions existed", async () => {
    const a = world();
    const id = await a.start();
    const old = structuredClone(a.w.saved) as unknown as { seq: number; tasks: Array<Record<string, unknown>> };
    for (const t of old.tasks) {
      delete t.kind;
      delete (t.policy as Record<string, unknown>).decisions;
    }
    const b = world({ state: old as unknown as EngineState });
    expect(b.t(id).policy.decisions).toBe("recommend");
  });
});

describe("what the third review found", () => {
  const local = { kind: "local" };
  const far = { id: "far", agent: "opencode", runtime: { kind: "ssh", hostId: "h" } };
  const carry = { canSplit: async () => true, push: async () => ({ ok: true as const, cwd: "/there" }), pull: async () => ({ ok: true as const }) };
  const onlyFar = { profiles: [far, ...["claude", "codex", "gemini", "cursor"].map((agent) => ({ id: agent, agent, runtime: local, auto: false }))], defaultProfileId: "far", policy: { qa: "always" } };
  const code = { "src/pay.ts": { added: ["export const pay = (n: number) => n * 2;"], removed: [] } };

  it("does not give a second review to an AI that was not allowed to do the first", async () => {
    const h = world({ settings: onlyFar, deps: carry });
    h.w.diffs = code;
    const a = await h.start("결제 로직 수정");
    await h.work(a);
    h.w.tree.files["src/pay.ts"] = "2";
    await h.report(a);
    await h.settle();
    h.e.recheck(a);
    await h.settle(5000);
    expect(h.w.opened.map((o) => o.taskId)).toEqual([a]);
    expect(h.t(a).status).toBe("waiting");
  });

  it("takes no verdict about a version that was changed since", async () => {
    const h = world({ settings: { policy: { qa: "always" } } });
    h.w.diffs = code;
    const a = await h.start("결제 로직 수정");
    await h.work(a);
    h.w.tree.files["src/pay.ts"] = "2";
    await h.report(a);
    await h.settle();
    const q = `${a}.Q1`;
    await h.work(q);
    const old = h.w.tokens[q]!;
    h.e.instruct(a, "범위 변경", false, [], undefined, { mode: "now" });
    await h.settle();
    expect(h.w.closed).toContain(h.w.cards[q]);
    const late = () => h.e.callTool(old, "qa_report", { verdict: "pass", summary: "정상 ok", cases: [{ name: "main", result: "pass" }] });
    expect(await late()).toHaveProperty("error");
    await h.endTurn(a);
    await h.work(a);
    h.w.tree.files["src/pay.ts"] = "3";
    await h.report(a);
    await h.settle();
    expect(await late()).toHaveProperty("error");
    await h.settle();
    expect(h.t(a).status).toBe("checking");
  });

  it.each(["pause", "cancel"] as const)("gives nobody the task when the window opens only after %s", async (how) => {
    const asked: OpenRequest[] = [];
    const h = world({ deps: { open: async (r) => { asked.push(r); return { ok: true }; } } });
    const a = await h.start("late window");
    expect(asked).toHaveLength(1);
    h.e[how](a);
    expect(h.e.launchFor(asked[0]!.cardId)).toEqual({ error: "stopped" });
    await h.settle();
    if (how === "cancel") return;
    h.e.instruct(a, "이것도 해 줘");
    h.e.resume(a);
    await h.settle();
    const spec = h.e.launchFor(asked.at(-1)!.cardId) as LaunchSpec;
    expect(spec.prompt).toContain("late window");
    expect(spec.prompt.match(/이것도 해 줘/g)).toHaveLength(1);
  });

  it("gives the first goal to the new card only, when it was stopped and started before the window came", async () => {
    const asked: OpenRequest[] = [];
    const h = world({ deps: { open: async (r) => { asked.push(r); return { ok: true }; } } });
    const a = await h.start("late window");
    h.e.pause(a);
    h.e.resume(a);
    await h.settle();
    h.e.cancel(a);
    h.e.retry(a);
    await h.settle();
    expect(asked).toHaveLength(3);
    expect(asked.slice(0, 2).map((r) => h.e.launchFor(r.cardId))).toEqual([{ error: "stopped" }, { error: "stopped" }]);
    expect((h.e.launchFor(asked[2]!.cardId) as LaunchSpec).prompt).toContain("late window");
  });

  it("records nothing that was said before the user stopped it and told it something else", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const h = world({ settings: { profiles: [far], defaultProfileId: "far", policy: { qa: "off" } }, deps: { ...carry, pull: async () => { await gate; return { ok: true as const }; } } });
    const a = await h.start("far work");
    await h.work(a);
    const early = h.report(a);
    await h.settle();
    h.e.pause(a);
    h.e.instruct(a, "다시 확인하세요");
    await h.settle();
    open();
    expect(await early).toHaveProperty("error");
    expect(h.t(a).report).toBeUndefined();
    expect(h.w.sent.at(-1)!.text).toContain("다시 확인하세요");
  });

  it("stays stopped when a call of the stopped turn ends late", async () => {
    const h = world();
    const a = await h.start();
    await h.work(a);
    h.e.pause(a);
    await h.settle(10_000);
    h.e.signal(h.w.cards[a]!, { type: "working", during: true });
    expect(h.t(a).status).toBe("paused");
    // A new prompt is the user's own.
    await h.sig(a, "working");
    expect(h.t(a).status).toBe("running");
  });

  it("follows a prompt that the user types right after stopping", async () => {
    const h = world();
    const a = await h.start();
    await h.work(a);
    h.e.pause(a);
    h.e.signal(h.w.cards[a]!, { type: "working", prompt: true });
    expect(h.t(a).status).toBe("running");
    // Stopped before its own prompt was heard of: that one still comes.
    await h.sig(a, "idle");
    h.e.instruct(a, "하나 더");
    await h.settle();
    h.e.pause(a);
    h.e.signal(h.w.cards[a]!, { type: "working", prompt: true });
    expect(h.t(a).status).toBe("paused");
    h.e.signal(h.w.cards[a]!, { type: "working", prompt: true });
    expect(h.t(a).status).toBe("running");
  });

  it("leaves a message with the agent that holds it, and says it again only when that one is gone", async () => {
    let held: string[] = [];
    const h = world({ deps: { unheard: (c) => h.e.taskByCard(c)!.outbox.filter((m) => held.includes(m.text)).map((m) => m.id) } });
    const said = (): number => h.w.sent.filter((x) => x.text.includes("추가 지시")).length + h.w.prompts.T1!.filter((x) => x.includes("추가 지시")).length;
    const a = await h.start();
    await h.work(a);
    h.e.pause(a);
    held = ["추가 지시"];
    h.e.instruct(a, "추가 지시");
    await h.settle();
    h.e.pause(a);
    h.e.resume(a);
    await h.settle();
    expect(said()).toBe(1);
    // It is ended while it still holds it.
    h.e.pause(a);
    h.e.signal(h.w.cards[a]!, { type: "idle" });
    h.e.signal(h.w.cards[a]!, { type: "closed" });
    h.e.resume(a);
    await h.settle();
    expect(said()).toBe(2);
  });

  it.each([true, false])("stays stopped when the first prompt comes after the CLI said it is ready (%s)", async (prompt) => {
    const h = world();
    const a = await h.start();
    await h.sig(a, "idle");
    h.e.pause(a);
    await h.settle(100);
    h.e.signal(h.w.cards[a]!, { type: "working", ...(prompt ? { prompt } : {}) });
    expect(h.t(a).status).toBe("paused");
    // Once when the user said so, and once more now that there is a turn to stop.
    expect(h.w.interrupted).toEqual([a, a]);
    if (prompt) {
      h.e.signal(h.w.cards[a]!, { type: "working", prompt });
      expect(h.t(a).status).toBe("running");
    }
  });

  it("takes a prompt typed right after a message was wiped before it was entered", async () => {
    let wiped = false;
    const h = world({ deps: { interrupt: () => (wiped ? "wiped" as const : undefined) } });
    const a = await h.start();
    await h.work(a);
    await h.sig(a, "idle");
    h.e.instruct(a, "하나 더");
    await h.settle();
    wiped = true;
    h.e.pause(a);
    expect(h.t(a).outbox.some((m) => m.text === "하나 더" && !m.sentAt)).toBe(true);
    h.e.signal(h.w.cards[a]!, { type: "working", prompt: true });
    expect(h.t(a).status).toBe("running");
  });

  it("says after a restart what its agent had not begun with, and only that", async () => {
    let held: string[] = [];
    const h = world({ deps: { unheard: (c) => h.e.taskByCard(c)!.outbox.filter((m) => held.includes(m.text)).map((m) => m.id) } });
    const a = await h.start();
    await h.work(a);
    h.e.pause(a);
    held = ["첫째 지시", "둘째 지시"];
    h.e.instruct(a, "첫째 지시");
    await h.settle();
    h.e.pause(a);
    h.e.instruct(a, "둘째 지시");
    await h.settle();
    held = ["둘째 지시"];
    await h.work(a);
    // The first one's result is not the end of the task.
    expect(await h.report(a)).toHaveProperty("error");
    h.e.dispose();
    const again = world({ state: h.w.saved });
    again.e.resume(a);
    await again.settle();
    expect(again.w.prompts[a]!.join()).toContain("둘째 지시");
    expect(again.w.prompts[a]!.join().split("첫째 지시").length).toBeLessThanOrEqual(2);
    expect(again.t(a).outbox.find((m) => m.text === "첫째 지시")!.sentAt).toBeTruthy();
  });

  it("tells two messages with the same words apart, and cancels an Enter that is still to come", async () => {
    const ids: string[][] = [];
    let held: string[] = [];
    let wiped = false;
    const h = world({ deps: {
      send: (_c, _t, m) => { ids.push(m); held = [...held, ...m]; return true; },
      unheard: () => held,
      interrupt: () => { if (wiped) { held = held.slice(0, -1); return "wiped" as const; } },
    } });
    const a = await h.start();
    await h.work(a);
    h.e.pause(a);
    h.e.instruct(a, "한 줄 추가");
    await h.settle();
    h.e.pause(a);
    h.e.instruct(a, "한 줄 추가");
    await h.settle();
    const [one, two] = h.t(a).outbox.filter((m) => m.text === "한 줄 추가").map((m) => m.id);
    expect(ids.flat()).toEqual(expect.arrayContaining([one, two]));
    // The end of the turn before is told once more: it looks idle, and its Enter is still to come.
    h.e.signal(h.w.cards[a]!, { type: "idle" });
    wiped = true;
    h.e.pause(a);
    expect(h.t(a).status).toBe("paused");
    expect(h.t(a).outbox.filter((m) => m.text === "한 줄 추가").map((m) => Boolean(m.sentAt))).toEqual([true, false]);
    // The first one was begun with; only the other one is said again after the session is gone.
    h.e.resume(a);
    await h.settle();
    held = held.filter((id) => id !== one);
    await h.sig(a, "working");
    expect(h.t(a).outbox.filter((m) => m.open).map((m) => m.id)).toEqual(held);
    expect(held).toContain(two);
    expect(await h.report(a)).toHaveProperty("error");
  });

  it("takes no report that was made before the new message arrived", async () => {
    let held: string[] = [];
    const h = world({ settings: { policy: { qa: "off" } }, deps: { unheard: (c) => h.e.taskByCard(c)!.outbox.filter((m) => held.includes(m.text)).map((m) => m.id) } });
    const a = await h.start();
    await h.work(a);
    await h.sig(a, "idle");
    held = ["하나 더"];
    h.e.instruct(a, "하나 더");
    await h.settle();
    expect(await h.report(a)).toHaveProperty("error");
    expect(h.t(a).session).toBe("starting");
    // A sign of the turn before does not make it one about the new message.
    await h.work(a);
    expect(await h.report(a)).toHaveProperty("error");
    held = [];
    await h.work(a);
    expect(await h.report(a)).not.toHaveProperty("error");
    expect(h.t(a).status).toBe("done");
  });

  it("knows its copy again when the first conversation never began", async () => {
    const seen: unknown[] = [];
    let ok = false;
    const push = async (t: Task, _p: unknown, _c: unknown, began: (c: { hostId: string; dir: string; id: string }) => void) => {
      seen.push((t.past ?? []).map((s) => s.copy?.id));
      if (!ok) { began({ hostId: "h", dir: "d", id: "0123456789abcdef" }); return { error: "place:failed" }; }
      return { ok: true as const, cwd: "/there", copy: { hostId: "h", dir: "d", id: "0123456789abcdef" } };
    };
    const h = world({ settings: { profiles: [far], defaultProfileId: "far", policy: { qa: "off" } }, deps: { ...carry, push } as never });
    const r = await h.e.create({ goal: "far work", cwd: "/p", profileId: "far" } as never) as { id: string };
    await h.settle();
    expect(h.t(r.id).status).toBe("failed");
    const again = world({ state: h.w.saved, settings: { profiles: [far], defaultProfileId: "far", policy: { qa: "off" } }, deps: { ...carry, push } as never });
    ok = true;
    again.e.retry(r.id);
    await again.settle();
    expect(seen.at(-1)).toEqual(["0123456789abcdef"]);
  });

  it("says again what was pasted but never entered", async () => {
    const h = world();
    const a = await h.start();
    await h.work(a);
    await h.sig(a, "idle");
    h.e.instruct(a, "추가 지시");
    await h.settle();
    h.e.pause(a);
    h.e.resume(a);
    await h.settle();
    expect(h.w.sent.filter((x) => x.text.includes("추가 지시"))).toHaveLength(2);
    await h.sig(a, "working");
    h.e.pause(a);
    h.e.resume(a);
    await h.settle();
    expect(h.w.sent.filter((x) => x.text.includes("추가 지시"))).toHaveLength(2);
  });

  it.each(["working", "idle"] as const)("does not take a reviewer's repeated verdict for one about the next version (%s)", async (then) => {
    let held = (_c: string): string[] => [];
    const h = world({ settings: { policy: { qa: "always" } }, deps: { unheard: (c) => held(c) } });
    h.w.diffs = code;
    const a = await h.start("결제 로직 수정");
    await h.work(a);
    h.w.tree.files["src/pay.ts"] = "2";
    await h.report(a);
    await h.settle();
    await h.work(`${a}.Q1`);
    await h.pass(`${a}.Q1`);
    h.w.tree.files["src/pay.ts"] = "3";
    await h.sig(`${a}.Q1`, then);
    held = (): string[] => h.t(`${a}.Q1`).outbox.map((m) => m.id);
    h.e.recheck(a);
    await h.settle();
    expect(h.t(a).qa).toHaveLength(2);
    expect(await h.pass(`${a}.Q1`)).toHaveProperty("error");
    expect(h.t(a).status).toBe("checking");
  });

  it("gives up only the copy that is gone", async () => {
    const h = world({ settings: { ...onlyFar, profiles: [...onlyFar.profiles, { ...far, id: "far2", runtime: { kind: "ssh", hostId: "h2" } }] }, deps: { ...carry, push: async (_t: Task, p: { id: string }) => ({ ok: true as const, cwd: "/there", copy: { hostId: "h", dir: p.id, id: p.id } }), pull: async (_t: Task, s: { profileId?: string; copy?: { missing?: boolean } }) => (s.profileId === "far2" ? ((s.copy!.missing = true), { error: "place:lost|x" }) : { ok: true as const }) } as never });
    const a = await h.start("far work");
    await h.work(a);
    await h.e.handoff(a, "far2");
    await h.settle();
    await h.work(a);
    await h.e.handoff(a, "claude");
    await h.settle();
    expect(h.t(a).statusReason).toContain("place:lost");
    await h.e.handoff(a, "claude");
    await h.settle();
    expect(h.t(a).sessions.map((s) => [s.copy?.dir, s.copy?.gone])).toEqual(expect.arrayContaining([["far", undefined], ["far2", true]]));
  });

  it("does not let a session go on that was opened just before the task was stopped", async () => {
    const h = world();
    const a = await h.start();
    const token = h.w.tokens[a]!;
    expect(h.e.mayRun(token)).toBe(true);
    h.e.pause(a);
    expect(h.e.mayRun(token)).toBe(false);
    // Its last word was on its way.
    await h.sig(a, "working");
    expect(h.t(a).status).toBe("paused");
    expect(await h.report(a)).toHaveProperty("error");
    expect(h.t(a)).toMatchObject({ status: "paused" });
    expect(h.t(a).report).toBeUndefined();
  });

  it("starts no part when the whole was stopped while the computer was looked at", async () => {
    let measured: Array<() => void> | null = null;
    const h = world({ deps: { canSplit: async () => { if (measured) await new Promise<void>((r) => { measured!.push(r); }); return true; } } });
    const a = await h.start();
    await h.work(a);
    measured = [];
    await h.call(a, "task_delegate", plan({ workspace: "worktree" }));
    const before = h.w.opened.length;
    h.e.pause(a);
    for (const go of measured) go();
    measured = null;
    await h.settle(5000);
    expect(h.w.opened).toHaveLength(before);
    expect(h.t(`${a}.1`).status).not.toBe("running");
  });

  it("does not turn a cancelled task over when the answer comes late", async () => {
    let answer!: () => void;
    const h = world({ settings: { profiles: [far], defaultProfileId: "claude" }, deps: { ...carry, turnError: async () => null, gitPlace: async () => { await new Promise<void>((r) => { answer = r; }); return { root: "/p", branch: "main", head: "abc", dirty: 2 }; } } });
    const a = await h.start("apart");
    await h.work(a);
    const done = h.e.handoff(a, "codex");
    await h.settle();
    h.e.cancel(a);
    answer?.();
    await done;
    await h.settle();
    expect(h.t(a)).toMatchObject({ status: "cancelled", profileId: "claude" });
    expect(h.w.opened).toHaveLength(1);
  });

  it("opens one window for a conversation that is asked for twice", async () => {
    const h = world();
    const a = await h.start();
    await h.work(a);
    await h.report(a);
    await h.sig(a, "closed");
    const n = h.w.opened.length;
    const [x, y] = await Promise.all([h.e.showSession(a), h.e.showSession(a)]);
    expect(x).toEqual(y);
    expect(h.w.opened).toHaveLength(n + 1);
  });

  it("tells a conversation that had to begin anew what the task is", async () => {
    const h = world();
    const a = await h.start("the whole goal");
    await h.work(a);
    await h.endTurn(a);
    h.e.pause(a);
    await h.sig(a, "closed");
    await h.e.showSession(a);
    h.e.signal(h.w.cards[a]!, { type: "session-id", id: "another", anew: true });
    await h.sig(a, "idle");
    h.e.instruct(a, "now the second part");
    await h.settle(3000);
    const last = [...h.w.sent.map((x) => x.text), ...h.w.prompts[a]!.slice(1)].find((x) => x.includes("now the second part"))!;
    expect(last).toContain("the whole goal");
    expect(last.match(/now the second part/g)).toHaveLength(1);
  });
});

describe("a review is about one version", () => {
  const at = (files: Record<string, string>, head = "h1"): TreeSnapshot => ({ git: false, head: "", files: {}, repos: { app: { git: true, head, branch: "main", files } } });
  /** Changed files of the fake: what differs in a repository, by content. */
  const files = async (_c: string, a: TreeSnapshot, b: TreeSnapshot) => Object.entries(b.repos ?? {}).flatMap(([r, x]) => Object.keys(x.files).filter((f) => a.repos?.[r]?.files[f] !== x.files[f]).map((f) => `${r}/${f}`));

  it("is made for work in a repository of the folder, and names its commit", async () => {
    const h = world({ deps: { changedFiles: files } });
    h.w.tree = at({});
    const id = await h.start();
    await h.work(id);
    h.w.tree = at({ "src/a.ts": "2" }, "h2");
    await h.report(id);
    expect(h.t(id)).toMatchObject({ status: "checking", qa: [{ reason: "codeOnly", kinds: ["func"], files: ["app/src/a.ts"], target: [{ repo: "app", branch: "main", head: "h2" }] }] });
    expect(h.t(id).qa[0]!.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    await h.pass(`${id}.Q1`);
    expect(h.t(id).status).toBe("done");
    // The next report of the same files keeps the pass; the one after that still knows of it.
    for (const n of [2, 3]) {
      await h.endTurn(id);
      h.e.instruct(id, "정리해줘");
      await h.work(id);
      await h.report(id);
      expect(h.t(id)).toMatchObject({ status: "done" });
      expect(h.t(id).qa).toHaveLength(n);
      expect(h.t(id).qa.at(-1)).toMatchObject({ kinds: [], carried: ["func"], verdict: "pass", reason: "kept" });
    }
    await h.endTurn(id);
    h.e.instruct(id, "하나 더");
    await h.work(id);
    h.w.tree = at({ "src/a.ts": "3" }, "h3");
    await h.report(id);
    expect(h.t(id).qa.at(-1)).toMatchObject({ kinds: ["func"], reason: "recheck", target: [{ head: "h3" }] });
  });

  it("does not say that nothing changed when it could not see everything", async () => {
    const h = world();
    h.w.tree = { ...h.w.tree, cut: true };
    const id = await h.start();
    await h.work(id);
    await h.report(id);
    expect(h.t(id).qa[0]).toMatchObject({ reason: "unseen", verdict: "skipped" });
    // Asked for by hand, somebody looks.
    expect(h.e.recheck(id)).toMatchObject({ ok: true });
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "checking" });
    expect(h.t(id).qa.at(-1)).toMatchObject({ kinds: ["func"], reason: "asked" });
  });

  it("says of an old round that it saw nothing of the repositories in the folder", async () => {
    const h = world({ deps: { changedFiles: files } });
    h.w.tree = at({});
    const id = await h.start();
    await h.work(id);
    await h.report(id);
    const saved = structuredClone(h.w.saved);
    const old = saved.tasks[0]!;
    old.baseline = { git: false, head: "", files: {} };
    delete old.qa[0]!.target;
    old.qa[0]!.fingerprint = "\nx:1";
    const g = world({ state: saved, deps: { changedFiles: files } });
    expect(g.t(id).qa[0]!.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    g.w.tree = at({ "src/a.ts": "2" }, "h2");
    await g.e.checkCurrent(id);
    expect(g.t(id)).toMatchObject({ status: "done", qaStale: true });
    expect(g.t(id).events.at(-1)).toMatchObject({ type: "qa:missed", text: "app/src/a.ts" });
  });

  it("does not take a report while a part's result is still on its way to the lead", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", { tasks: [{ title: "부분", goal: "해줘", done_criteria: ["끝"] }] });
    await h.work(`${id}.1`);
    await h.report(`${id}.1`);
    expect(await h.report(id)).toMatchObject({ error: expect.stringContaining("new message") });
    expect(h.t(id).status).not.toBe("done");
    await h.endTurn(id);
    await h.work(id);
    expect(await h.report(id)).toMatchObject({ text: expect.stringContaining("Recorded") });
  });

  it("adds up the time in each state", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.settle(10_000);
    await h.report(id);
    await h.settle(60_000);
    h.e.instruct(id, "더");
    await h.work(id);
    expect(h.t(id).spent!.running).toBeGreaterThanOrEqual(10_000);
    expect(h.t(id).spent!.done).toBeGreaterThanOrEqual(60_000);
  });
});

describe("a line the user has begun in the terminal", () => {
  const setupTyping = async () => {
    const line = { open: true };
    const h = world({ deps: { halfTyped: () => line.open } });
    const id = await h.start();
    await h.work(id);
    await h.report(id);
    await h.endTurn(id);
    return { h, id, line };
  };
  it("holds an instruction back, says so, and passes it on once when the line is free", async () => {
    const { h, id, line } = await setupTyping();
    h.e.instruct(id, "go on");
    await h.settle(5000);
    expect(h.w.sent).toEqual([]);
    expect(h.t(id).status).toBe("running");
    await h.settle(6000);
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "attention:typing" });
    line.open = false;
    h.e.lineFree(h.w.cards[id]!);
    await h.settle(1000);
    expect(h.w.sent.map((m) => m.text)).toEqual(["[User] go on"]);
    expect(h.t(id).status).toBe("running");
    h.e.lineFree(h.w.cards[id]!);
    await h.settle(1000);
    expect(h.w.sent).toHaveLength(1);
  });
  it("lets what the user sends there go first", async () => {
    const { h, id, line } = await setupTyping();
    h.e.instruct(id, "go on");
    await h.settle();
    line.open = false;
    h.e.lineFree(h.w.cards[id]!);
    await h.sig(id, "working");
    await h.settle(3000);
    expect(h.w.sent).toEqual([]);
    await h.sig(id, "idle");
    expect(h.w.sent.map((m) => m.text)).toEqual(["[User] go on"]);
  });
});

describe("a result and what was asked after it", () => {
  const waiting = async () => {
    const h = world({ settings: { policy: { qa: "always", autoFix: false } } });
    const id = await h.start();
    h.w.tree.files = { "a.ts": "2" };
    await h.work(id);
    await h.report(id);
    await h.settle();
    const q = [...h.w.opened].at(-1)!.taskId;
    await h.work(q);
    return { h, id, q };
  };
  it("a new instruction makes the last report no answer: neither a review nor a yes may end the task with it", async () => {
    const { h, id, q } = await waiting();
    await h.failQa(q);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "decision" });
    h.e.instruct(id, "one more thing");
    await h.settle();
    expect(h.t(id).report).toBeUndefined();
    // What it had said can still be read, also after a restart.
    expect(h.w.saved.tasks.find((x) => x.id === id)!.earlier).toMatchObject([{ summary: `완료 done ${id}` }]);
    expect(h.e.instruct(id, "x".repeat(20_001), false, [{ name: "a.txt", path: "/in/a.txt", size: 1 }])).toEqual({ error: "too_long" });
    // Refused is refused: nothing of it stays, and line ends of another system do not count.
    expect(h.t(id).attachments).toBeUndefined();
    expect(h.e.create({ goal: "a\r\n".repeat(7000) + "끝", cwd: "/p" })).toMatchObject({ ok: true });
    expect(h.e.recheck(id)).toEqual({ error: "no_report" });
    expect(h.e.accept(id)).toHaveProperty("error");
    await h.work(id);
    await h.call(id, "task_ask", { to: "user", text: "어느 쪽으로 할까요?" });
    expect(h.e.recheck(id)).toHaveProperty("error");
    expect(h.e.accept(id)).toHaveProperty("error");
    expect(h.t(id).status).toBe("waiting");
  });
  it("a file git keeps track of, edited while it is reviewed, holds the pass back; a leftover does not", async () => {
    for (const [f, status] of [["b.ts", "waiting"], ["run.log", "done"]] as const) {
      const h = world({ settings: { policy: { qa: "always" } }, deps: { trackedOf: async (_c, files) => files.filter((x) => x === "b.ts") } });
      const id = await h.start();
      h.w.tree.files = { "a.ts": "2" };
      await h.work(id);
      await h.report(id);
      await h.settle();
      h.w.tree.files = { "a.ts": "2", [f]: "x" };
      const q = [...h.w.opened].at(-1)!.taskId;
      await h.work(q);
      await h.pass(q);
      await h.settle();
      expect([f, h.t(id).status]).toEqual([f, status]);
    }
  });
});

describe("what a project sets for itself", () => {
  it("notes are not kept where the project has turned them off", async () => {
    const kept: string[] = [];
    const h = world({ settings: { memory: true, projects: { "/p": { memory: false } } }, deps: { remember: (_d, _k, text) => { kept.push(text); return { ok: true } as never; } } });
    const id = await h.start();
    await h.work(id);
    expect(JSON.stringify(await h.call(id, "memory_save", { kind: "rule", text: "x" }))).toContain("turned off");
    expect(kept).toEqual([]);
  });
});

it("loads a task whose history is missing", async () => {
  const h = world();
  const id = await h.start();
  await h.work(id);
  await h.report(id);
  const state = structuredClone(h.w.saved);
  for (const x of state.tasks as Array<Partial<Task>>) { delete x.events; delete x.spent; delete x.statusAt; }
  expect(world({ state }).e.get(id)).toMatchObject({ id, events: expect.any(Array) });
});
