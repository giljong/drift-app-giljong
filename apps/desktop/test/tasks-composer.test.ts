/** What is being written for one project never becomes part of a task of another. */
import { afterEach, expect, it, vi } from "vitest";
import { normalizeSettings } from "../src/shared/task-core";
import { mountTasksUi } from "../src/renderer/tasks-ui";

// Loaded with the module, before a test sets its own.
vi.hoisted(() => { (globalThis as any).document = { addEventListener() {} }; });
vi.mock("../src/renderer/tasks-views", () => ({ mountTaskViews: () => ({ render() {}, projectChanged() {} }) }));
vi.mock("../src/renderer/tasks-home", () => ({ mountProjectSide: () => ({}) }));
vi.mock("../src/renderer/files-tree", () => ({ askFsText: vi.fn(), askFsConfirm: vi.fn() }));
vi.mock("../src/renderer/tasks-space", () => ({ mountSpace: () => ({}) }));
vi.mock("../src/renderer/tasks-usage", () => ({ mountUsageView: () => ({ tokensOf: async () => null }) }));
vi.mock("../src/renderer/tasks-progress", () => ({ mountProgress: () => ({ load() {} }) }));
vi.mock("../src/renderer/tasks-chat-view", () => ({ mountChat: () => ({ paint() {}, load() {} }) }));
vi.mock("../src/renderer/drawer-resize", () => ({ attachDrawerResize() {} }));

/** As much of an element as the composer needs. */
class El {
  style = {};
  dataset: Record<string, string> = {};
  classList = { toggle() {}, remove() {}, add() {}, contains: () => false };
  options = [];
  value = "";
  innerHTML = "";
  textContent = "";
  children = new Map<string, El>();
  listeners: Record<string, Array<(e: any) => void>> = {};
  querySelector(k: string): El {
    if (!this.children.has(k)) this.children.set(k, new El());
    return this.children.get(k)!;
  }
  querySelectorAll() { return []; }
  addEventListener(k: string, f: (e: any) => void) { (this.listeners[k] ??= []).push(f); }
  fire(k: string, e: object = {}) { for (const f of this.listeners[k] ?? []) f({ target: this, preventDefault() {}, stopPropagation() {}, ...e }); }
  contains() { return false; }
  setSelectionRange() {}
  setAttribute() {}
  focus() {}
  replaceChildren() {}
  scrollIntoView() {}
}
afterEach(() => vi.unstubAllGlobals());

async function setup() {
  const settings = normalizeSettings({ projects: { "/a": { name: "Alpha" }, "/b": { name: "Beta" } } });
  let finish: (r: unknown) => void = () => {};
  const calls: any[] = [];
  const marked: unknown[][] = [];
  const kept = new Map<string, string>();
  /** What the outbox held each time it was put on disk. */
  const flushed: string[] = [];
  const tasks = {
    state: async () => ({ tasks: [], settings, agents: { codex: true }, signedOut: [], missing: [], hosts: [], accounts: {}, decisions: [], live: {} }),
    onChanged() {}, onLive() {}, onFocus() {},
    flushStorage: () => flushed.push(kept.get("drift.tasks.outbox") ?? ""),
    create: (p: unknown) => { calls.push(structuredClone(p)); return new Promise((r) => (finish = r)); },
  };
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  vi.stubGlobal("window", { cursorTerm: { getPathForFile: (f: { path: string }) => f.path, tasks, issues: { call: async () => ({ connections: [], links: [], pushes: [], sent: [], calls: {}, gh: false }), onChanged() {} }, inbox: { markDelegated: (...p: unknown[]) => marked.push(p) } }, addEventListener() {}, setInterval() {}, setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) });
  vi.stubGlobal("CSS", { escape: (s: string) => s });
  const all: El[] = [];
  vi.stubGlobal("document", { createElement() { const el = new El(); all.push(el); return el; }, addEventListener() {}, activeElement: null });
  for (const k of ["ResizeObserver", "MutationObserver"]) vi.stubGlobal(k, class { observe() {} });
  const list = new El();
  const ui = mountTasksUi({ listHost: list, stageHost: new El(), boardStage: new El(), viewStage: new El(), viewBar: new El(), board: { refreshTask() {} }, defaultFolder: () => undefined, onChange() {}, onOpenDrawer() {}, show() {}, onProject() {}, onBadge() {}, sessions: () => [] } as any);
  await ui.ready;
  const composer = all.find((e) => e.children.has("[data-goal]"))!;
  const goal = composer.querySelector("[data-goal]");
  const form = composer.querySelector("[data-new]");
  const write = (s: string) => { goal.value = s; goal.fire("input"); };
  return {
    ui, calls, marked, flushed, goal, write,
    first: () => all.find(e => e.children.has("[data-next]"))!.querySelector("[data-first]").innerHTML,
    send: (s: string) => { write(s); form.fire("submit"); },
    drop: (p: string) => form.fire("drop", { dataTransfer: { files: [{ name: "x.txt", path: p }] } }),
    made: async () => { finish({ ok: true, id: "T1" }); await Promise.resolve(); await Promise.resolve(); },
    newIn: (dir: string) => {
      const b: any = { dataset: {}, matches: (s: string) => s === "[data-new-in]", closest: (s: string) => (s === "button" ? b : s === "[data-project]" ? { dataset: { project: dir } } : null) };
      list.fire("click", { target: b });
    },
  };
}
const asked = (entryId: string) => ({ kind: "inbox", entryId, title: "A" }) as any;

it("keeps what is written while another task is being made, also with no project chosen", async () => {
  const u = await setup();
  u.ui.compose({ goal: "start A", cwd: "/a" });
  u.send("start A");
  u.ui.compose({ goal: "request B", cwd: "/b", origin: asked("b") });
  u.write("request B with more details");
  await u.made();
  expect(u.goal.value).toBe("request B with more details");
  u.newIn("/b");
  expect(u.goal.value).toBe("request B with more details");
});

it("전송과 동시에 첫 메시지를 대화에 표시하고 원래 입력창을 비운다", async () => {
  const u = await setup();
  u.newIn("/a");
  u.send("start A");
  // Before anything answers it is on disk: a crash from here on does not lose it.
  expect(u.flushed.at(-1)).toContain("start A");
  expect(u.first()).toContain("start A");
  await u.made();
  expect(u.goal.value).toBe("");
});

it.each([true, false])("does not take files and origin of a request to another project (project chosen: %s)", async (chosen) => {
  const u = await setup();
  if (chosen) u.newIn("/a");
  u.ui.compose({ goal: "request A", cwd: "/a", origin: asked("a") });
  u.drop("/a/x.txt");
  u.newIn("/b");
  u.send("new task B");
  await u.made();
  expect(u.calls.at(-1)).toMatchObject({ goal: "new task B", cwd: "/b", files: [] });
  expect(u.calls.at(-1).origin).toBeUndefined();
  expect(u.marked).toEqual([]);
});

it("keeps files and requests that came after sending, and files without words", async () => {
  const u = await setup();
  u.newIn("/a");
  u.send("summarize");
  u.drop("/a/new.pdf");
  u.newIn("/b");
  await u.made();
  u.newIn("/a");
  u.send("summarize this one");
  expect(u.calls.at(-1).files).toEqual(["/a/new.pdf"]);
  await u.made();
  u.drop("/a/one.txt");
  u.newIn("");
  u.write("summary");
  u.newIn("/a");
  u.send("go");
  expect(u.calls.at(-1).files).toEqual(["/a/one.txt"]);
});

it("does not send a request twice when a project was chosen meanwhile", async () => {
  const u = await setup();
  u.ui.compose({ goal: "request A", cwd: "/a", origin: asked("a"), files: [{ name: "x.txt", path: "/a/x.txt" }] });
  u.send("request A");
  u.newIn("/a");
  await u.made();
  expect(u.goal.value).toBe("");
  u.send("next");
  expect(u.calls.at(-1)).toMatchObject({ goal: "next", files: [] });
  expect(u.calls.at(-1).origin).toBeUndefined();
});

it("keeps the same words written for another project", async () => {
  const u = await setup();
  u.newIn("/b");
  u.write("run the tests");
  u.newIn("");
  u.ui.compose({ goal: "run the tests", cwd: "/a" });
  u.send("run the tests");
  u.newIn("/b");
  await u.made();
  expect(u.goal.value).toBe("run the tests");
});
