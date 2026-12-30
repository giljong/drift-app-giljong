import { normalizeSettings } from "../../apps/desktop/src/shared/task-core";

const settings = normalizeSettings({});
const tasks = [];
let changed;
window.__scene = { data: {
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
      if (early) notify(); else setTimeout(notify, 100);
      resolve({ ok: true, id });
    };
  }),
  "support.state": () => ({ guide: false }),
  "tasks.state": () => ({
    settings, tasks, decisions: [], live: {}, services: [],
    agents: { codex: true, claude: true }, missing: [], signedOut: [], hosts: [], accounts: {},
  }),
} };
await import("./stub.js");
await import("../../apps/desktop/src/renderer/main.ts");
