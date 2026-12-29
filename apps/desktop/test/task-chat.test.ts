/** A task as a conversation, what goes on between AIs, and the projects with their chats. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createView } from "../electron/mobile/view";
import type { TasksState, TaskView } from "../electron/tasks/service";
import { chatOf, reportText, stepsText } from "../src/renderer/tasks-chat";
import { setLocale } from "../src/renderer/i18n";
import { sidebarHtml, FEW, type Chat, type SidebarInput } from "../src/renderer/tasks-sidebar";
import { chaptersOf, movesOf, teamMap } from "../src/shared/collab";
import { normalizeSettings, type Task } from "../src/shared/task-core";
import { world } from "./helpers/engine-world";

beforeEach(() => { vi.useFakeTimers(); setLocale("en"); });
afterEach(() => { vi.useRealTimers(); });

/** A lead that gives one part away, gets it back, reports, is found wanting and does it again. */
async function story() {
  const h = world();
  const id = await h.start("Build it", { policy: { qa: "always", delegation: "auto" } });
  await h.work(id);
  await h.call(id, "task_delegate", { tasks: [{ title: "Part one", goal: "g", done_criteria: ["d"], scope: ["src/a"] }] });
  await h.endTurn(id);
  const part = `${id}.1`;
  await h.work(part);
  await h.report(part);
  await h.settle(3000);
  await h.sig(id, "working");
  h.w.tree = { git: true, head: "h", files: { "src/a.ts": "1" } };
  await h.report(id);
  await h.settle(3000);
  const qa = h.w.opened.map((o) => o.taskId).find((x) => x.includes(".Q"))!;
  await h.failQa(qa, "It breaks");
  await h.settle(3000);
  const family = (): Task[] => h.w.saved.tasks.length ? h.w.saved.tasks : [];
  return { h, id, part, qa, family, root: () => family().find((x) => x.id === id)! };
}

it("has a word for every kind of tool, in both languages", () => {
  const items = [{ tools: { read: 1, edit: 1, run: 1, search: 1, web: 1, agent: 1, other: 2 } }] as unknown as Parameters<typeof stepsText>[0];
  for (const l of ["en", "ko"] as const) { setLocale(l); expect(stepsText(items)).not.toContain("task."); }
});

describe("what goes on between AIs", () => {
  it("names who gave, who handed in, who reviewed and what was sent back, in the order it happened", async () => {
    const { id, part, qa, family, root } = await story();
    const moves = movesOf(root(), family());
    const kinds = moves.map((m) => m.kind);
    for (const k of ["request", "delegate", "result", "review", "verdict", "defects"]) expect(kinds).toContain(k);
    expect(kinds.indexOf("delegate")).toBeLessThan(kinds.indexOf("result"));
    expect(kinds.indexOf("review")).toBeLessThan(kinds.indexOf("verdict"));
    expect(moves.find((m) => m.kind === "delegate")).toMatchObject({ from: id, to: part });
    expect(moves.find((m) => m.kind === "verdict")).toMatchObject({ from: qa, to: id, state: "fail", round: 1 });
    expect(moves.find((m) => m.kind === "defects")).toMatchObject({ from: qa, to: id, text: "It breaks" });
    expect(chaptersOf(root(), moves)).toHaveLength(1);
    expect(teamMap(root(), family()).links).toEqual(expect.arrayContaining([{ from: id, to: part, kind: "delegate" }, { from: id, to: qa, kind: "review" }]));
  });
});

describe("a task as a conversation", () => {
  it("puts words, folded calls, moves and reports in order, and leaves out what Drift typed", async () => {
    const { family, root } = await story();
    const at = root().createdAt;
    const items = chatOf(root(), family(), { steps: [
      { kind: "user", text: "[Drift] Task T1. …", at },
      { kind: "ai", text: "I start.", at: at + 1 },
      { kind: "tool", tool: "Bash", text: "ls", at: at + 2, state: "ok" }, { kind: "tool", tool: "Read", text: "a.ts", at: at + 3, state: "ok" },
      { kind: "ai", text: "Done.", at: at + 4 },
      { kind: "user", text: "typed by hand", at: at + 5 },
    ] });
    expect(items[0]).toMatchObject({ k: "user", text: "Build it" });
    expect(JSON.stringify(items)).not.toContain("[Drift] Task");
    expect(items.filter((i) => i.k === "steps")).toHaveLength(1);
    expect(items.filter((i) => i.k === "ai").map((i) => (i as { text: string }).text)).toEqual(["I start.", "Done."]);
    expect(items.some((i) => i.k === "user" && i.text === "typed by hand")).toBe(true);
    expect(items.some((i) => i.k === "move")).toBe(true);
    expect(items.at(-1)!.at).toBeGreaterThanOrEqual(items[0]!.at);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });
  it("copies a whole report with everything in it", () => {
    const text = reportText("Title", { at: 1, outcome: "done", summary: "**Did** it", changedFiles: ["a.ts"], artifacts: [], checks: ["npm test: ok"], unverified: ["Windows"] } as unknown as Task["report"] & object);
    expect(text).toMatch(/^# Title\n\n\*\*Did\*\* it/);
    for (const w of ["- a.ts", "- npm test: ok", "- Windows"]) expect(text).toContain(w);
  });
  it("is the same on a phone, without secrets", async () => {
    const { family, id } = await story();
    const s = { tasks: family().map((x) => ({ ...x, session: "idle" })) as unknown as TaskView[], settings: normalizeSettings({}), decisions: [], live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
    const v = createView(() => s);
    const f = v.activity(id, { steps: [{ kind: "ai", text: "The key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", at: 5 }], plan: [], source: "log" })!;
    expect(f.chat.map((c) => c.k)).toEqual(expect.arrayContaining(["user", "ai", "move"]));
    expect(JSON.stringify(f.chat)).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    const d = v.detail(id, () => "")!;
    expect(d.sections.map((k) => k.id)).toContain("collab");
    expect(d.modes.map((m) => m.id)).toEqual(["", "chat", "quick", "team", "careful"]);
  });
});

it("tells a phone that a chat has its answer, in the same words as the window", async () => {
  const h = world();
  const id = await h.start("1+1?", { mode: "chat" });
  await h.work(id);
  await h.endTurn(id);
  const s = { tasks: h.w.saved.tasks.map((x) => ({ ...x, session: "idle" })) as unknown as TaskView[], settings: normalizeSettings({}), decisions: [], live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
  const d = createView(() => s).detail(id, () => "")!;
  expect(d.status.text).toBe("Answered");
  expect(d.who).toMatch(/^Chat/);
});

it("sends a phone neither folders nor addresses of other computers", async () => {
  const h = world();
  const id = await h.start("일", { mode: "chat" });
  await h.work(id);
  const s = { tasks: h.w.saved.tasks.map((x) => ({ ...x, session: "idle" })) as unknown as TaskView[], settings: normalizeSettings({}), decisions: [], live: {}, agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
  const step = (tool: string, text: string) => ({ kind: "tool" as const, tool, text, at: 5, state: "ok" as const });
  const log = { source: "log" as const, plan: [], steps: [step("Read", "/srv/mock/app/x.ts"), step("Bash", "git fetch dev@fake.example:/srv/mock/app"), step("Edit", "src/a/b.ts")] };
  const out = JSON.stringify(createView(() => s).activity(id, log as never));
  expect(out).not.toMatch(/srv\/mock|fake\.example/);
  expect(out).toContain("x.ts");
  expect(out).toContain("src/a/b.ts");
});
it("shows files with the words they came with, and a choice the AI made as its own", async () => {
  const h = world();
  const id = await h.start("일", { mode: "chat" });
  await h.work(id);
  await h.endTurn(id);
  h.e.instruct(id, "이것도 봐줘", false, [{ name: "a.txt", path: "/f/a.txt", size: 1 }]);
  const x = h.t(id);
  x.questions.push({ id: "q", from: id, to: "user", text: "Which?", at: 1, answer: "Blue", answeredAt: 2, by: "ai" });
  const users = chatOf(x, [x], { steps: [] }).filter((i) => i.k === "user");
  expect(users).toMatchObject([{ text: "일" }, { text: "이것도 봐줘", files: ["/f/a.txt"] }]);
  expect(users[0]).not.toHaveProperty("files");
  expect(movesOf(x, [x]).find((m) => m.kind === "answer")).toMatchObject({ auto: true });
});

describe("projects with their chats", () => {
  const x = (n: number, o: object = {}): TaskView => ({ id: `T${n}`, rootId: `T${n}`, title: `<b>chat ${n}</b>`, status: "done", ...o }) as unknown as TaskView;
  const chat = (n: number, o: object = {}): Chat => ({ x: x(n, o), tone: "ok", mark: "done", status: "Done", on: false, line: "", at: n });
  const input = (o: Partial<SidebarInput> = {}): SidebarInput => ({
    projects: [{ dir: "/a", roots: [] }] as unknown as SidebarInput["projects"], chats: () => Array.from({ length: 9 }, (_, i) => chat(i + 1)), name: () => "A", current: "/a", open: null, writing: false,
    closed: new Set(), all: new Set(), archived: false, find: "", words: (k) => k.title, ...o });
  const ids = (html: string): string[] => [...html.matchAll(/data-open="(T\d+)"/g)].map((m) => m[1]!);
  it("shows the latest first and the rest when asked, and escapes titles", () => {
    expect(ids(sidebarHtml(input())).length).toBe(FEW);
    expect(ids(sidebarHtml(input({ all: new Set(["/a"]) })))).toHaveLength(9);
    expect(ids(sidebarHtml(input({ closed: new Set(["/a"]) })))).toHaveLength(0);
    expect(sidebarHtml(input())).not.toContain("<b>chat");
  });
  it("finds chats, also in a folded project", () => {
    expect(ids(sidebarHtml(input({ find: "chat 7", closed: new Set(["/a"]) })))).toEqual(["T7"]);
  });
});
