/** What a phone is shown and may ask for: rules without a server. The connection itself is in mobile.test.ts. */
import { X509Certificate } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { fingerprint, makeCertificate } from "../electron/mobile/cert";
import { instructionRequestId } from "../electron/mobile/server";
import { optionsOf } from "../electron/mobile/service";
import { createView, titleForPhone, decisionView, forPhone } from "../electron/mobile/view";
import { normalizeSettings } from "../src/shared/task-core";
import { isOwnNetwork, isPrivateNet, pairingLink } from "../src/shared/mobile";
import { pageOf } from "../src/shared/task-env";
import { decisionsOf, type Decision } from "../src/shared/decisions";
import { setLocale } from "../src/renderer/i18n";
import { bareReason, reasonText } from "../src/renderer/tasks-format";
import { nearPath } from "../src/renderer/tasks-flow";
import type { TasksState, TaskView } from "../electron/tasks/service";

beforeEach(() => setLocale("en"));
const ID = (n: number): string => `command-id-000000-${n}`;

describe("a private network turned on later", () => {
  it("is told apart from other addresses", () => {
    expect(["100.64.0.1", "100.127.255.1", "100.63.0.1", "100.128.0.1", "192.168.0.1", "10.0.0.1"].map(isPrivateNet)).toEqual([true, true, false, false, false, false]);
  });
});

describe("certificate", () => {
  it("is a valid one that signs itself, new for each computer", () => {
    const a = makeCertificate();
    const x = new X509Certificate(a.cert);
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.subject).toBe("CN=Drift");
    expect(new Date(x.validTo).getTime()).toBeGreaterThan(Date.now() + 19 * 365 * 86_400_000);
    expect(fingerprint(a.cert)).not.toBe(fingerprint(makeCertificate().cert));
  });
});

describe("who gets in", () => {
  it("only own networks", () => {
    for (const a of ["192.168.0.3", "10.1.2.3", "172.20.1.1", "100.101.2.3", "127.0.0.1", "::ffff:192.168.0.3", "fd7a:115c::1", "fe80::1"]) expect(isOwnNetwork(a), a).toBe(true);
    for (const a of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1", "", "evil"]) expect(isOwnNetwork(a), a).toBe(false);
  });
});

describe("what a phone sees", () => {
  it("says why a task stopped in words, not in codes", () => {
    const d = (text: string): Decision => ({ id: "T-1:stuck:blocked:1", kind: "stuck", taskId: "T-1", rootId: "T-1", taskTitle: "One", at: 1, text, reason: "blocked", options: [{ id: "retry" }] });
    expect(decisionView(d("no_report")).line).not.toContain("no_report");
    expect(decisionView(d("no_report")).text).toBe("");
    // Said once: as the line, not again below it.
    expect(decisionView(d("No access to the folder")).line).toBe("No access to the folder");
    expect(decisionView(d("No access to the folder")).text).toBe("");
    expect(decisionView(d("No access to the folder\nAsk the owner")).text).toBe("Ask the owner");
  });

  it("never offers what only the terminal can answer", () => {
    const d: Decision = { id: "T-1:approval:1", kind: "approval", taskId: "T-1", rootId: "T-1", taskTitle: "One", at: 1, text: "", reason: "tool", options: [{ id: "session" }, { id: "allow", tone: "primary" }], terminalOnly: true };
    const v = decisionView(d);
    expect(v.options.map((o) => o.id)).toEqual(["allow"]);
    expect(v.note).not.toBe("");
  });
});

describe("new work and project notes from a phone", () => {
  it("takes known options only, and never how much an AI may do", () => {
    expect(optionsOf({ kind: "document", qa: "always", confirmResult: "true", worktree: "true", permission: "auto", decisions: "auto", git: "merge" })).toEqual({ kind: "document", worktree: true, policy: { qa: "always", confirmResult: true } });
    expect(optionsOf({ kind: "x", qa: "none", worktree: true })).toEqual({ policy: {} });
    expect(optionsOf(null)).toEqual({ policy: {} });
  });

  it("한 휴대폰의 같은 지시는 명령 번호가 달라도 같은 번호이고, 다른 기기나 잘못된 번호와 섞이지 않는다", () => {
    const key = instructionRequestId("phone", ID(1), ID(40));
    expect(key).toBeTruthy();
    expect(instructionRequestId("phone", ID(2), ID(40))).toBe(key);
    expect(instructionRequestId("other", ID(2), ID(40))).not.toBe(key);
    expect(instructionRequestId("phone", ID(3), undefined)).toBe("phone:" + ID(3));
    expect(instructionRequestId("phone", ID(4), "x".repeat(65))).toBeUndefined();
  });

  it("shortens folders in a part's title however they are written, and nothing else of it", () => {
    const of = (title: string): string => titleForPhone(title, true);
    expect(of("file:///Users/hong/secretco/shop/a.ts 보기")).toBe("…/a.ts 보기");
    expect(of("폴더 「/Users/hong/secretco/shop」 정리")).toBe("폴더 「…/shop」 정리");
    expect(of("\\\\nas01\\secretco\\shop 정리")).toBe("…\\shop 정리");
    expect(of("/Users/hong/My Work/secretco/shop 정리")).toBe("…/shop 정리");
    expect(of("scp://hong@secretco.host/x 확인")).toBe("… 확인");
    expect(of("C:\\Users\\hong\\secretco\\shop 정리")).toBe("…/shop 정리");
    for (const plain of ["주문/결제 화면 정리", "src/cart/coupon.ts 수정", "https://example.com/a/b 확인", "and/or 처리"]) expect(of(plain)).toBe(plain);
    expect(of("/Users/hong/shop 정리하고 src/b.ts 수정")).toBe("…/shop 정리하고 src/b.ts 수정");
    // The user's own title keeps its words, but no password.
    expect(titleForPhone("/Users/hong/shop password=hunter2", false)).toMatch(/^\/Users\/hong\/shop (?!.*hunter2)/);
  });

  it("puts a task whose part waits for the user first and says what it waits for", () => {
    const task = (o: object): TaskView => ({ id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a", cwd: "/a", profileId: "claude", agent: "claude", status: "delegated", session: "idle", sessions: [], dependsOn: [], qa: [], events: [], activeMs: 0, updatedAt: 1, ...o }) as unknown as TaskView;
    const s = { tasks: [task({}), task({ id: "T2", role: "implement", status: "waiting", waitingFor: "question" })], settings: normalizeSettings({}), decisions: [], live: {} } as unknown as TasksState;
    const [row] = createView(() => s).rows(s);
    expect(row).toMatchObject({ id: "T1", stage: "need", status: { tone: "need" }, files: 0, total: 1 });
    expect(row).not.toHaveProperty("qa");
  });

  it("lists every task that has not ended, and some of each project, however many others are done", () => {
    const task = (id: string, dir: string, status: string, updatedAt: number): TaskView => ({ id, rootId: id, role: "lead", title: id, goal: "", projectDir: dir, cwd: dir, profileId: "claude", agent: "claude", status, session: "idle", sessions: [], dependsOn: [], qa: [], events: [], addenda: [], activeMs: 0, updatedAt, ...(status === "done" ? { finishedAt: updatedAt } : {}) }) as unknown as TaskView;
    const s = { tasks: [task("old", "/b", "paused", 1), task("bad", "/b", "failed", 1), ...Array.from({ length: 12 }, (_, i) => task(`b${i}`, "/b", "done", 2 + i)), ...Array.from({ length: 300 }, (_, i) => task(`a${i}`, "/a", "done", 100 + i))], settings: normalizeSettings({}), decisions: [], live: {} } as unknown as TasksState;
    const rows = createView(() => s).rows(s);
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(["old", "bad"]));
    expect(rows.filter((r) => r.folder === "/b")).toHaveLength(12);
    expect(rows.filter((r) => r.folder === "/a")).toHaveLength(200);
  });

  it("says on a phone what a passed review leaves open, and that later changes need a new one", () => {
    const x = { id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a", cwd: "/a", profileId: "claude", agent: "claude", status: "done", session: "idle", sessions: [], dependsOn: [], scope: [], events: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], activeMs: 0, updatedAt: 1,
      report: { summary: "Done", changedFiles: [], artifacts: [], checks: [], unverified: [] },
      qa: [{ n: 1, kinds: ["func"], carried: [], reason: "always", verdict: "pass", startedAt: 1, verify: { status: "failed", summary: "typecheck: /Users/me/a.ts TOKEN=abc", detail: "ssh me@qa.internal" }, results: { func: { verdict: "pass", summary: "", cases: [], defects: [], unverified: ["Node 22"], evidence: [], at: 1 } } }] } as unknown as TaskView;
    const s = { tasks: [x], settings: normalizeSettings({}), decisions: [], live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
    const sections = () => createView(() => s).detail("T1", () => "")!.sections;
    expect(sections().map((k) => k.id).slice(0, 2)).toEqual(["checks", "result"]);
    expect(JSON.stringify(sections()[0])).toMatch(/Failed: typecheck.*1 not verified/);
    const ok = { status: "passed", summary: "typecheck ✓ · …ck --token DEMO_TOKEN_987654 ✓ · test -f /Users/qa/.env ✓" } as const;
    const said = JSON.stringify(createView(() => ({ ...s, tasks: [{ ...x, qa: [{ ...x.qa[0]!, verify: ok }] }] })).detail("T1", () => "")!.sections);
    expect(said).toContain("typecheck");
    expect(said).not.toMatch(/DEMO_TOKEN|Users/);
    for (const name of ["type-check", "tsc"]) expect(JSON.stringify(createView(() => ({ ...s, tasks: [{ ...x, qa: [{ ...x.qa[0]!, verify: { status: "passed", summary: `${name} ✓` } }] }] })).detail("T1", () => "")!.sections)).toContain(name);
    // What the check printed stays on the computer.
    expect(JSON.stringify(createView(() => s).detail("T1", () => ""))).not.toMatch(/Users|abc|qa\.internal/);
    x.qaStale = true;
    expect(sections()[0]!.blocks[0]).toMatchObject({ t: "p", text: expect.stringContaining("does not cover the current files") });
    expect(JSON.stringify(sections()[0])).toContain("Passed before the files changed");
  });

  it("tells who should look again, what went between two AIs, and which of two folders it is", () => {
    const base = { rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a/demo/shop", cwd: "/a/demo/shop", profileId: "claude", agent: "claude", status: "done", session: "idle", sessions: [], dependsOn: [], scope: [], events: [], questions: [], proposals: [], handoffs: [], addenda: [], outbox: [], doneCriteria: [], activeMs: 0, createdAt: 1, updatedAt: 1, qa: [], report: { at: 5, summary: "Done", changedFiles: [], artifacts: [], checks: [], unverified: [] } };
    const lead = { ...base, id: "T1", qaStale: true, qa: [{ n: 1, kinds: ["func"], carried: [], reason: "always", files: [], verdict: "pass", startedAt: 1, results: { func: { verdict: "pass", summary: "", cases: [], defects: [], unverified: [], evidence: [], at: 1 } } }] };
    const part = (id: string, title: string, dependsOn: string[] = []) => ({ ...base, id, role: "implement", title, goal: "Look at /Users/secret/place", dependsOn, ...(id === "T1.2" ? { createdAt: 9 } : {}) });
    const other = { ...base, id: "T2", rootId: "T2", projectDir: "/b/check/shop", cwd: "/b/check/shop" };
    const s = { tasks: [lead, part("T1.1", "Rules"), part("T1.2", "Page", ["T1.1"]), other], settings: normalizeSettings({}), decisions: [], live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
    const v = createView(() => s);
    const d = v.detail("T1", () => "")!;
    expect(d.review).toMatchObject({ act: "Have AI review again", line: expect.stringContaining("another AI can review") });
    const team = JSON.stringify(d.sections.find((k) => k.id === "team"));
    expect(team).toContain("after Rules");
    expect(team).not.toContain("after T1.1");
    const sub = v.detail("T1.2", () => "")!;
    expect(sub.review).toBeNull();
    const moves = sub.sections.find((k) => k.id === "moves")!;
    expect(JSON.stringify(moves)).toContain("Page");
    expect(JSON.stringify(team) + JSON.stringify(moves) + JSON.stringify(d.sections.find((k) => k.id === "collab"))).not.toContain("/Users/secret");
    // Called by the first line it was given, alone and next to others.
    const named = { ...s, tasks: [lead, part("T1.1", "/Users/secret/place0 check"), part("T1.3", "Fix (/Users/secret/place1) now"), part("T1.2", "~/secret/place2", ["T1.1"])].map((x) => ({ ...x, goal: "" })) } as unknown as TasksState;
    for (const tasks of [named.tasks, named.tasks.slice(0, 2)]) for (const id of ["T1", "T1.1"]) {
      const said = JSON.stringify(createView(() => ({ ...named, tasks })).detail(id, () => ""));
      expect(said).not.toContain("secret");
      expect(said).toContain("place0 check");
    }
    // The lead is the page it was opened from: no way in circles.
    expect(JSON.stringify(moves)).not.toContain('"open":"T1"');
    expect(d.sections.some((k) => k.id === "goal")).toBe(false);
    expect(v.projects(s).map((p) => p.name).sort()).toEqual(["shop · check", "shop · demo"]);
  });

  it("sends reasons as words and codes, never folders or names of other computers", () => {
    const secret = ["me@box.example", "/Users/me", "/srv/x"];
    const x = { id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/p/a", cwd: "/p/a", profileId: "claude", agent: "claude", status: "failed", session: "none", sessions: [{ agent: "opencode", place: "opencode acp@ssh:h1", runtime: { kind: "ssh", hostId: "h1" }, startedAt: 1 }], dependsOn: [], scope: [], qa: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], policy: {}, activeMs: 0, createdAt: 1, updatedAt: 1,
      statusReason: "place:unreachable|ssh me@box.example:/srv/x failed", worktree: { path: "/p/wt", branch: "b" },
      events: [{ type: "place:error", at: 1, text: "place:unreachable|me@box.example:/srv/x" }, { type: "status:failed", at: 2, text: "Error: cannot open /Users/me/secret here" }, { type: "folder:kept", at: 3, text: "failed|/Users/me/wt is locked" }] } as unknown as TaskView;
    const d = { id: "d", kind: "stuck", taskId: "T1", rootId: "T1", taskTitle: "One", reason: "failed", at: 1, text: x.statusReason, options: [] } as unknown as Decision;
    const s = { tasks: [x], settings: normalizeSettings({}), decisions: [d], live: {}, agents: {}, signedOut: [], missing: [], hosts: [{ id: "h1", name: "Box" }], accounts: {}, services: {} } as unknown as TasksState;
    const v = createView(() => s);
    const safe = forPhone(s);
    const all = JSON.stringify([v.detail("T1", () => ""), v.rows(safe), v.projects(safe), safe.decisions.map(decisionView)]);
    for (const w of secret) expect(all).not.toContain(w);
    expect(all).toContain("cannot be reached");
    // The place its session ran at, whatever the profile says now.
    expect(all).toContain("SSH · Box");
    // The folder of the failed task can be put away from the phone as well.
    expect(v.detail("T1", () => "")!.actions.map((a) => a.id)).toContain("tidy");
    const f = v.activity(x.id, { steps: [{ kind: "tool", tool: "Bash", text: "cat /p/a/x.txt", at: 5, state: "ok" }], plan: [], source: "log" });
    expect(JSON.stringify(f)).not.toContain("/p/a");
  });

  it("lets nothing through but codes and what people wrote, wherever an error is shown", () => {
    const bad = "cannot reach build-host:22 in /Users/me/My Secret Folder/app";
    const base = { id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/Users/me/My Secret Folder/app", cwd: "/Users/me/My Secret Folder/app", profileId: "claude", agent: "claude", session: "none", sessions: [], dependsOn: [], scope: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], policy: {}, activeMs: 0, createdAt: 1, updatedAt: 1 };
    const x = { ...base, status: "waiting", waitingFor: "account", statusReason: bad, hold: { kind: "account", text: bad },
      env: { port: 1, server: { phase: "failed", error: bad }, setup: { state: "failed", at: 1, error: bad } },
      events: ["status:waiting", "error:account", "session:error", "session:attention", "env:error"].map((type) => ({ type, at: 1, text: bad })),
      qa: [{ n: 1, kinds: ["func"], carried: [], reason: "code", files: [], results: { func: { verdict: "error", summary: bad, cases: [], defects: [], unverified: [], evidence: [], at: 1 } }, verify: { status: "error", summary: bad, detail: bad }, verdict: "error", startedAt: 1 }] } as unknown as TaskView;
    const gate = { ...x, id: "T2", rootId: "T2", waitingFor: "decision", hold: undefined, statusReason: `gate: ${bad}` } as TaskView;
    const s = (tasks: TaskView[]): TasksState => ({ tasks, settings: normalizeSettings({}), decisions: decisionsOf({ tasks: tasks as never, approvals: [], handoverTo: () => [] }), live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} }) as unknown as TasksState;
    const raw = s([x, gate]);
    expect(raw.decisions.map((d) => d.kind).sort()).toEqual(["account", "qa"]);
    const safe = forPhone(raw);
    const v = createView(() => raw);
    const out = ["T1", "T2"].map((id) => ({ ...v.detail(id, () => "")!, sections: v.detail(id, () => "")!.sections.filter((k) => k.id !== "details") }));
    const flow = v.activity("T1", { steps: [], plan: [], source: "log" });
    const all = JSON.stringify([out, v.rows(safe).map(({ folder: _f, ...r }) => r), safe.decisions.map(decisionView), flow]);
    for (const w of ["build-host", "Secret", "Folder/app"]) expect(all).not.toContain(w);
    expect(all).toContain("The computer shows the details");
    // Questions and reports are said as they were written, also when they look like one of our codes.
    const q = { ...base, status: "waiting", waitingFor: "question", statusReason: "env: which one, prod or dev?", qa: [], events: [{ type: "status:waiting", at: 1, text: "env: which one, prod or dev?" }], questions: [{ id: "q", from: "T1", to: "user", text: "env: which one, prod or dev?", at: 1 }] } as unknown as TaskView;
    expect(createView(() => s([q])).rows(forPhone(s([q])))[0]!.note).toContain("env: which one, prod or dev?");
    expect(reasonText({ ...q, role: "lead" } as never)).toBe("env: which one, prod or dev?");
    expect(["env:windows_value|API_URL", "place:failed Error: x", "place:both_changed|a.js", "worktree: /x", "dependency:T1.2", "verify_failed"].map(bareReason)).toEqual(["env:windows_value|API_URL", "place:failed", "place:both_changed", "worktree_failed", "dependency:T1.2", "verify_failed"]);
  });

  it("takes one word for no code unless it is one, and names no computer", () => {
    expect(["memory_full", "team_account", "buildhost", "env:production", "place:mybox", "attention:https://x", "qa_fail", "no_docker", "unknown_result"].map(bareReason)).toEqual(["memory_full", "team_account", "on_pc", "env:on_pc", "place:on_pc", "attention:prompt", "qa_fail", "no_docker", "unknown_result"]);
    const x = { id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a", cwd: "/a", profileId: "far", agent: "acp", status: "blocked", session: "idle", sessions: [{ cardId: "c", agent: "acp", profileId: "far", startedAt: 1, remote: true, runtime: { kind: "ssh", hostId: "h" } }], dependsOn: [], scope: [], qa: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], policy: {}, activeMs: 0, createdAt: 1, updatedAt: 1,
      events: [{ type: "status:blocked", at: 1, text: "env:production 값이 필요합니다" }], report: { summary: "env:production 값이 필요합니다", changedFiles: [], artifacts: [], checks: [], unverified: [] }, statusReason: "env:production 값이 필요합니다", outbox: [] } as unknown as TaskView;
    const raw = { tasks: [x], settings: normalizeSettings({ profiles: [{ id: "far", label: "F", agent: "acp", command: "a", runtime: { kind: "ssh", hostId: "h" } }] }), decisions: decisionsOf({ tasks: [x] as never, approvals: [], handoverTo: () => [] }), live: { T1: { at: 1, tool: "Bash", what: "/opt/x/curl https://qa.internal", state: "fail" } }, agents: {}, signedOut: [], missing: [], hosts: [{ id: "h", name: "10.0.0.7", bare: true }], accounts: {}, services: {} } as unknown as TasksState;
    const all = JSON.stringify([createView(() => raw).detail("T1", () => ""), createView(() => raw).rows(forPhone(raw)), forPhone(raw).decisions.map(decisionView)]);
    // What an AI reported is said as it wrote it.
    expect(all).toContain("env:production 값이 필요합니다");
    for (const w of ["10.0.0.7", "qa.internal", "/opt/x"]) expect(all).not.toContain(w);
  });

  it("takes a folder off a path only where the path begins", () => {
    expect(nearPath("cd /p/a && cat /p/a/x.txt '/p/a/y z' /backup/p/a/x", "/p/a")).toBe("cat x.txt 'y z' /backup/p/a/x");
  });

  it("shows the page of a task's own server only while that server runs", () => {
    const t = (phase: string, url = "http://t7.localhost:4231/"): Parameters<typeof pageOf>[0] => ({ id: "T7", preview: "http://t7.localhost:4231/a", env: { port: 4231, server: { phase: phase as "on", url } } });
    expect(pageOf(t("on"))).toBe("http://t7.localhost:4231/a");
    expect(pageOf(t("on", "http://t7.localhost:5000/"))).toBeUndefined();
    for (const p of ["stopped", "failed", "starting"]) expect(pageOf(t(p))).toBeUndefined();
    expect(pageOf({ id: "T7", preview: "http://t7.localhost:4231/" })).toBeUndefined();
    expect(pageOf({ id: "T7", preview: "http://t7.localhost:4231/", previewAuto: false })).toBe("http://t7.localhost:4231/");
    expect(pageOf({ id: "T7", preview: "http://localhost:3000/" })).toBe("http://localhost:3000/");
  });

  it("offers an AI by its own place and program, not by what this computer has", () => {
    const profiles = [
      { id: "far", agent: "opencode", runtime: { kind: "ssh", hostId: "h" } },
      { id: "none", agent: "acp", runtime: { kind: "ssh", hostId: "h" } },
      { id: "old", agent: "claude", runtime: { kind: "ssh", hostId: "h" } },
      { id: "box", agent: "opencode", runtime: { kind: "docker", image: "bad image" } },
    ];
    const s = { tasks: [], settings: normalizeSettings({ profiles }), decisions: [], live: {}, agents: { claude: true, opencode: false }, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
    const ready = Object.fromEntries(createView(() => s).profiles(s).map((p) => [p.id, p.ready]));
    expect(ready).toMatchObject({ far: true, none: false, old: false, box: false, claude: true });
    // Not turned into work on this computer.
    expect(s.settings.profiles.find((p) => p.id === "old")!.runtime).toEqual({ kind: "ssh", hostId: "h" });
  });

  it("tells a phone the projects, what an AI does, and how a waiting task can start", () => {
    const task = (o: object): TaskView => ({ id: "T1", rootId: "T1", role: "lead", title: "One", goal: "", projectDir: "/a", cwd: "/a", profileId: "claude", agent: "claude", status: "running", session: "working", sessions: [], dependsOn: [], scope: [], qa: [], events: [], questions: [], proposals: [], handoffs: [], addenda: [], doneCriteria: [], policy: {}, activeMs: 0, createdAt: 1, updatedAt: 1, ...o }) as unknown as TaskView;
    const s = {
      tasks: [task({}), task({ id: "T2", rootId: "T2", title: "Two", status: "queued", session: "none", statusReason: "files", heldBy: ["T1"], canSplit: true })],
      settings: normalizeSettings({ projects: { "/a": { name: "Shop" }, "/b": {} } }), decisions: [], live: { T1: { at: 5, tool: "Bash", what: "npm test", state: "run" } }, agents: { claude: true }, signedOut: [], missing: [], hosts: [], accounts: {}, services: {},
    } as unknown as TasksState;
    const v = createView(() => s);
    expect(v.projects(s)).toMatchObject([{ dir: "/a", name: "Shop", working: 1, waiting: 1 }, { dir: "/b", name: "b", working: 0, live: "", last: "" }]);
    expect(v.rows(s).find((r) => r.id === "T1")!.live).toContain("npm test");
    // A call that ends without a new time is news as well.
    const pulse = () => v.rows(s).find((r) => r.id === "T1")!.pulse;
    const before = pulse();
    s.live.T1!.state = "fail";
    expect(pulse()).not.toBe(before);
    s.live.T1!.state = "run";
    const d = v.detail("T2", () => "")!;
    expect(d.wait).toMatchObject({ by: [{ id: "T1" }] });
    expect(d.actions.filter((a) => a.hint).map((a) => a.id)).toEqual(expect.arrayContaining(["worktree", "start"]));
    expect(d.actions.find((a) => a.id === "start")!.confirm).toContain("T1");
    expect(d.actions.find((a) => a.id === "worktree")!.confirm).toBe("");
    const f = v.activity("T1", { steps: [{ kind: "tool", tool: "Bash", text: "npm test --host qa.internal", note: "Ask guest@qa.internal", at: 5, state: "fail", out: "1 failed at /Users/me" }], plan: [], source: "log" });
    expect(f!.items[0]).toMatchObject({ kind: "do", state: "fail", body: expect.stringContaining("computer") });
    // Of what went well: no folders, addresses and passwords, in the line, the list and what a command printed.
    s.live.T1 = { ...s.live.T1!, state: "ok", tool: "Bash", note: undefined, what: "git fetch dev@fake.example:/srv/mock/app", said: "" };
    expect(v.rows(forPhone(s)).find((r) => r.id === "T1")!.live).toContain("git fetch");
    s.tasks.find((k) => k.id === "T1")!.events.push({ at: 6, type: "asked", text: "T2: **password**: FakeValue123" }, { at: 7, type: "delegated", text: "T2" });
    s.tasks.find((k) => k.id === "T2")!.title = "Sign in password: FakeValue123";
    const ok = JSON.stringify([v.rows(forPhone(s)).filter((r) => r.id === "T1").map(({ folder: _f, ...r }) => r), v.activity("T1", { steps: [{ kind: "tool", tool: "Bash", text: "pwd", at: 5, state: "ok", out: "/srv/mock/app\norigin dev@fake.example:/srv/mock/app" }], plan: [], source: "log" })]);
    expect(ok).toContain("password");
    expect(ok).not.toMatch(/srv|fake\.example|FakeValue123/);
    // Why it failed is read on the computer: the words of a call may name others.
    expect(JSON.stringify(f)).not.toMatch(/qa\.internal|Users/);
    expect(f!.steps).toEqual([{ kind: "tool", text: "[Bash] npm" }]);
    expect(v.activity("T1", { steps: [{ kind: "tool", tool: "Bash", text: "curl -I https://qa.internal/x", at: 5, state: "fail" }], plan: [], source: "log" })!.steps).toEqual([{ kind: "tool", text: "[Bash] curl" }]);
    expect(JSON.stringify(v.activity("T1", { steps: [{ kind: "tool", tool: "web_fetch", text: "https://qa.internal/x", at: 5, state: "fail" }], plan: [], source: "log" }))).not.toContain("qa.internal");
  });
});

it("puts everything a phone needs into the QR code", () => {
  const u = new URL(pairingLink({ addresses: ["192.168.0.2:47830", "100.64.1.2:47830"], pin: "p-_", code: "c", name: "내 PC & 1", id: "h-1" }));
  expect([u.protocol, u.host, u.searchParams.get("a"), u.searchParams.get("p"), u.searchParams.get("n"), u.searchParams.get("i")]).toEqual(["drift:", "pair", "192.168.0.2:47830,100.64.1.2:47830", "p-_", "내 PC & 1", "h-1"]);
});
