import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTeamService } from "../electron/team/service";
import { originNews } from "../src/shared/task-origin";
import {
  applyPage, asRequests, cleanServerUrl, emptyCopy, enqueue, rebase, runStateOf, teamEntryId, untouched, withPending,
  type Op, type SyncPage, type TeamTask,
} from "../src/shared/team-sync";

const task = (id: string, seq: number, more: Partial<TeamTask> = {}): TeamTask => ({
  id, number: 1, projectId: null, title: id, body: "", status: "todo", requesterId: "u1", assigneeId: null, run: null, version: 1, seq, createdAt: 1, updatedAt: 1, ...more,
});
const page = (seq: number, tasks: TeamTask[], more: Partial<SyncPage> = {}): SyncPage => ({ workspace: { id: "w", name: "Team", seq }, reset: false, members: [], projects: [], tasks, messages: [], results: [], activity: [], ...more });
const op = (body: object, id = "o"): Op => ({ id, workspaceId: "w", at: 5, ...body }) as Op;
const full = applyPage(emptyCopy("w", "Team"), page(3, [task("a", 1), task("b", 3)], { reset: true }));

describe("server address", () => {
  it("sends a password unencrypted only inside a private network", () => {
    expect(cleanServerUrl("192.168.0.10:3900")).toBe("http://192.168.0.10:3900");
    expect(cleanServerUrl("http://100.100.1.2:3900/")).toBe("http://100.100.1.2:3900");
    expect(cleanServerUrl("drift.example.com")).toBe("https://drift.example.com");
    expect(cleanServerUrl("https://example.com/drift/api/info")).toBe("https://example.com/drift");
    expect(cleanServerUrl("http://drift.example.com")).toBeNull();
    expect(cleanServerUrl("8.8.8.8:80")).toBeNull();
    expect(cleanServerUrl("https://a:b@example.com")).toBeNull();
    expect(cleanServerUrl("file:///etc")).toBeNull();
    expect(cleanServerUrl("")).toBeNull();
  });
});

describe("a computer without a team", () => {
  it("does nothing at all: no file, no call", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-team-"));
    let calls = 0;
    const team = createTeamService({
      dir: () => dir, device: () => "PC", openExternal: () => undefined, changed: () => undefined, notify: () => undefined, onRequests: () => undefined,
      secrets: { available: async () => true, ready: async () => undefined, has: () => false, get: () => "", set: async () => true },
      fetch: async () => { calls++; throw new Error("offline"); },
    });
    try {
      expect(team.view()).toMatchObject({ server: null, user: null, workspaces: [], waiting: 0 });
      expect(await team.claim({ workspaceId: "w", taskId: "t", runId: "r" }, "Claude Code")).toEqual({ ok: true });
      expect(await team.signIn("http://example.com", { how: "password", email: "a", password: "b" })).toEqual({ error: "bad_address" });
      expect([readdirSync(dir), calls]).toEqual([[], 0]);
    } finally {
      team.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the copy", () => {
  it("takes newer rows and ignores a late answer", () => {
    const c = applyPage(full, page(5, [task("a", 5, { title: "new" })]));
    expect(c.tasks.map((t) => [t.id, t.title])).toEqual([["b", "b"], ["a", "new"]]);
    expect(applyPage(c, page(4, [task("a", 4, { title: "old" })]))).toBe(c);
  });
  it("starts over when the server was restored from a backup", () => {
    expect(applyPage(full, page(1, [task("a", 1)], { reset: true }))).toMatchObject({ seq: 1, tasks: [{ id: "a" }] });
  });
});

describe("waiting changes", () => {
  it("show at once, and refused ones do not", () => {
    const edit = op({ kind: "edit", taskId: "a", body: { title: "mine", agent: null }, base: 1, was: { title: "a" } });
    expect(withPending(full, [edit], "u1").tasks[0]).toMatchObject({ id: "a", title: "mine", version: 1 });
    expect(withPending(full, [{ ...edit, failed: { error: "conflict", message: "" } }], "u1").tasks[0]!.title).toBe("a");
    expect(withPending(full, [{ ...edit, workspaceId: "other" }], "u1")).toEqual(full);
  });
  it("keep only the last state of a run, and the first look of an edited field", () => {
    const run = (state: string, more = {}) => op({ kind: "run", taskId: "a", body: { id: "r", agent: "Codex", state }, ...more }, state);
    const q = enqueue(enqueue([], run("working", { starts: true })), run("done"));
    expect(q).toMatchObject([{ id: "working", starts: true, body: { state: "done" } }]);
    const e = (title: string, was: string) => op({ kind: "edit", taskId: "a", body: { title }, base: 1, was: { title: was } }, title);
    expect(enqueue(enqueue([], e("x", "a")), e("y", "x"))).toMatchObject([{ body: { title: "y" }, was: { title: "a" } }]);
  });
  it("build on the answer to the change before them", () => {
    const later = op({ kind: "edit", taskId: "n", body: { title: "t" }, base: 0, was: { title: "" } });
    expect(rebase([later], op({ kind: "task", body: { id: "n", title: "" } }), task("n", 9))[0]).toMatchObject({ base: 1 });
    expect(rebase([later], op({ kind: "task", body: { id: "z", title: "" } }), task("z", 9))[0]).toMatchObject({ base: 0 });
  });
  it("pass by a foreign change only when it touches nothing of theirs", () => {
    const mine = op({ kind: "edit", taskId: "a", body: { title: "t" }, base: 1, was: { title: "a" } }) as never;
    expect(untouched(mine, task("a", 4, { status: "done", version: 2 }))).toBe(true);
    expect(untouched(mine, task("a", 4, { title: "theirs", version: 2 }))).toBe(false);
  });
});

describe("personal tasks made from team tasks", () => {
  const origin = { kind: "team" as const, entryId: teamEntryId("a"), channel: "Team", title: "a", from: "Ann", text: "a", at: 1, takenAt: 1, team: { workspaceId: "w", taskId: "a", runId: "r" } };
  const members = [{ id: "u1", name: "Kim" }, { id: "u2", name: "Kim" }] as never;
  const news = (t: TeamTask) => originNews(origin, asRequests({ ...full, members, tasks: [t] }, "u1", 50), 50, true);
  it("hear when the team rewrites, cancels or takes over the task", () => {
    expect(news(task("a", 1))).toBeNull();
    expect(news(task("a", 1, { body: "more" }))).toMatchObject({ kind: "changed", text: "a\n\nmore" });
    expect(news(task("a", 1, { status: "cancelled" }))).toMatchObject({ kind: "withdrawn" });
    const run = (userId: string) => ({ run: { id: "x", userId, agent: "Codex", state: "working" as const, startedAt: 2, updatedAt: 2 } });
    // Also from someone with the same name.
    expect(news(task("a", 1, run("u2")))).toMatchObject({ kind: "taken", by: "Kim" });
    expect(news(task("a", 1, run("u1")))).toBeNull();
  });
  it("say nothing about workspaces that were not read", () => {
    expect(originNews(origin, { channels: ["aos"], me: "", keepMs: Infinity, requests: [] }, 50, true)).toBeNull();
  });
  it("tell the team a state and nothing else", () => {
    expect((["running", "waiting", "paused", "done", "failed", "cancelled", "qa_running"] as never[]).map((status) => runStateOf({ status }))).toEqual(["working", "waiting", "waiting", "done", "failed", "stopped", "working"]);
  });
});
