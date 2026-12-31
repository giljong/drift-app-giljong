import { normalizeSettings } from "../../apps/desktop/src/shared/task-core";
import { decisionsOf } from "../../apps/desktop/src/shared/decisions";

const settings = normalizeSettings({});
// Kept over a reload: the same task in the other language.
const tasks = JSON.parse(localStorage.getItem("ui-tasks") ?? "[]");
let changed;
const decisions = () => decisionsOf({ tasks, approvals: [], handoverTo: () => [] });
/** The last task after a review: why it stopped, what the reviewer said and what the checks did. */
window.review = (statusReason, result, verify = { status: "passed", summary: "ok" }, screen) => {
  const task = tasks.at(-1);
  const at = Date.now();
  Object.assign(task, { status: "waiting", waitingFor: "decision", statusReason, session: "idle", updatedAt: at, report: { outcome: "done", summary: "설정 화면을 고쳤습니다.", changedFiles: ["a.ts"], artifacts: [], checks: [], unverified: [], at },
    qa: [{ n: task.qa.length + 1, kinds: ["func"], carried: [], reason: "always", files: ["a.ts"], verify, verdict: result?.verdict ?? "unverified", startedAt: at - 1000, finishedAt: at,
      results: result ? { func: { summary: "일부를 확인하지 못했습니다.", cases: [], defects: [], unverified: [], evidence: [], at, ...result } } : {} }] });
  // A second reviewer, whatever it came to.
  if (screen) {
    task.qa[0].kinds = ["func", "ui"];
    task.qa[0].results.ui = { cases: [], defects: [], unverified: [], evidence: [], at, ...screen };
  }
  delete task.uncertainInstructions;
  localStorage.setItem("ui-tasks", JSON.stringify(tasks));
  changed({ roots: [{ id: task.id, tasks: [task] }], accounts: {}, decisions: decisions(), signedOut: [], missing: [] });
};
window.decided = [];
window.__scene = { settings: { locale: localStorage.getItem("ui-lang") ?? "ko" }, data: {
  "tasks.onChanged": cb => { changed = cb; },
  "tasks.usage": () => ({ rows: [] }),
  "tasks.activity": () => ({ steps: [{ kind: "ai", text: "시험 응답입니다.", at: Date.now() }], plan: [], source: "log" }),
  "tasks.create": input => new Promise(resolve => {
    window.request = input.requestId;
    window.finish = (fail, early) => {
      if (fail) return resolve({ error: "no_folder" });
      const id = "T" + (tasks.length + 1);
      const now = Date.now();
      const task = { ...input, id, rootId: id, title: input.goal, role: "lead", status: "running",
        policy: settings.policy, profileId: settings.profiles[0].id, agent: settings.profiles[0].agent,
        cwd: "/demo", projectDir: "/demo", workspace: "shared", session: "working", sessions: [],
        scope: [], materials: [], dependsOn: [], relatedIds: [], handoffs: [], addenda: [], questions: [],
        outbox: [], nudges: 0, qa: [], proposals: [], events: [], activeMs: 0, spent: {},
        statusAt: now, createdAt: now, updatedAt: now };
      tasks.push(task);
      const notify = () => changed({ roots: [{ id, tasks: [task] }], accounts: {}, decisions: [], signedOut: [], missing: [] });
      // Stopped before anybody knew whether its AI got the task.
      window.doubt = goal => { Object.assign(task, { goal, status: "paused", statusReason: "restart", session: "closed", uncertainInstructions: ["first"], updatedAt: Date.now() }); notify(); };
      if (early) notify(); else setTimeout(notify, 100);
      resolve({ ok: true, id });
    };
  }),
  "tasks.decide": (id, input) => new Promise(resolve => { window.decided.push(input); window.answer = resolve; }),
  "tasks.memory": () => [],
  "tasks.sessions": () => [],
  "tasks.act": (action, id) => { window.acted = action + " " + id; return { ok: true }; },
  "support.state": () => ({ guide: false }),
  "tasks.state": () => ({
    settings, tasks, decisions: decisions(), live: {}, services: [], requests: { ledger: "fixture", now: Date.now() },
    agents: { codex: true, claude: true }, missing: [], signedOut: [], hosts: [], accounts: {},
  }),
} };
// Inject a second task engine only for the workspace scenario. Both engines own a T1.
let environments = [], takeHosts, notifyRemote;
const remote = { ...window.__scene.data["tasks.state"](), settings: normalizeSettings({}), tasks: [] };
const host = { id: "lab", hostId: "lab-uuid", name: "Linux", is: "on", level: "all", kind: "wsl", projects: [], need: 0 };
window.addEnvironment = () => { environments = [host]; takeHosts(environments); };
window.transfers = [];
window.setLabOnline = on => { host.is = on ? "on" : "off"; takeHosts(environments); };
const remoteApi = {
  state: async () => remote,
  onChanged: cb => { notifyRemote = cb; },
  onFocus() {}, onLive() {}, flushStorage() {}, sessions: async () => [], memory: async () => [], usage: async () => ({ rows: [] }),
  activity: async () => ({ steps: [], plan: [], source: "log" }),
  saveSettings: async next => (remote.settings = next),
  create: async input => {
    const task = { ...tasks[0], ...input, projectDir: input.cwd, title: input.goal };
    remote.tasks.push(task);
    const emit = () => notifyRemote({ roots: [{ id: task.id, tasks: [task] }], accounts: {}, decisions: [], signedOut: [], missing: [] });
    window.completeRemote = () => { task.status = "done"; task.session = "idle"; emit(); };
    setTimeout(emit, 60);
    return { ok: true, id: task.id };
  },
};
Object.assign(window.__scene.data, {
  "hosts.view": () => environments,
  "hosts.onChanged": cb => { takeHosts = cb; },
  "hosts.tasks": () => remoteApi,
  "hosts.planSend": () => ({ kind: "git", branch: "main", changed: 1, secrets: [], ignored: [] }),
  "hosts.sendProject": (id, o) => {
    window.transfers.push([id, o.local, o.changes]);
    const dir = host.projects.length ? "/home/demo/copy2" : "/home/demo/copy";
    host.projects.push({ local: o.local, dir, kind: "git", at: Date.now() });
    takeHosts(environments);
    return { ok: true, dir };
  },
  "hosts.receive": (id, task, into, expected) => {
    if (!expected.sync || host.is !== "on") throw Error("Unexpected sync");
    window.transfers.push([id, task, expected.dir]);
    return { ok: true, kind: "git", synced: 1, branch: "drift/lab/main" };
  },
});
await import("./stub.js");
await import("../../apps/desktop/src/renderer/main.ts");
