/** The user changes how far an existing task may go with Git: never past the limits above it, and what is shown is what holds. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitLevel } from "../src/shared/git-policy";
import { gitStanding, normalizeSettings } from "../src/shared/task-core";
import { eventText, gitOpen, gitSummary } from "../src/renderer/tasks-format";
import { world } from "./helpers/engine-world";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const PUSH = { tool: "Bash", detail: "git push origin work", risks: [] };
const part = { goal: "Build the API", done_criteria: ["works"], agent: "claude" };

/** Settings that can change while the task goes on. */
async function begun(git: GitLevel = "merge", o: { task?: GitLevel; project?: GitLevel } = {}) {
  const settings = normalizeSettings({ policy: { git }, ...(o.project ? { projects: { "/p": { policy: { git: o.project } } } } : {}) });
  const h = world({ deps: { settings: () => settings } });
  const id = await h.start("Do it", { policy: { git: o.task ?? "commit" } });
  await h.work(id);
  const levels = () => { const g = gitStanding(settings, h.t(id)); return [g.now ?? g.level, g.level]; };
  const push = () => h.e.askApproval(h.w.cards[id]!, PUSH);
  /** Refused by the limit, or left to the user as any other call. */
  const pushIs = async () => { const p = push(); const asked = h.e.decisions().length > 0; h.e.dropApprovals(h.w.cards[id]!); return asked ? "asked" : (await p)?.allow === false ? "refused" : "?"; };
  return { h, id, settings, levels, pushIs };
}

describe("more", () => {
  it("counts from the next instruction on, in a new process of the same conversation that is told", async () => {
    const { h, id, levels, pushIs } = await begun();
    expect(await pushIs()).toBe("refused");
    expect(gitOpen(h.t(id))).toBe(true);
    expect(h.e.setGit(id, "push")).toEqual({ ok: true });
    // Nothing that runs is disturbed, and it does not get more than it was started with.
    expect([h.w.closed, h.w.interrupted, h.t(id).status]).toEqual([[], [], "running"]);
    expect(levels()).toEqual(["commit", "push"]);
    expect(await pushIs()).toBe("refused");
    await h.report(id);
    await h.endTurn(id);
    h.e.instruct(id, "이제 Push해 줘");
    await h.settle(3000);
    expect(h.w.closed).toEqual([h.w.cards[id]]);
    expect(h.w.sent).toEqual([]);
    expect(h.w.opened.at(-1)).toMatchObject({ taskId: id, sessionId: `sid-${id}` });
    expect(h.w.prompts[id]!.at(-1)).toMatch(/not a request[\s\S]*maximum: push[\s\S]*이제 Push해 줘/);
    await h.work(id);
    expect(levels()).toEqual(["push", "push"]);
    expect(await pushIs()).toBe("asked");
    // Told once, and the process stays from then on.
    await h.report(id);
    await h.endTurn(id);
    h.e.instruct(id, "하나 더");
    await h.settle(3000);
    expect(h.w.sent.at(-1)!.text).toContain("하나 더");
    expect(h.w.sent.at(-1)!.text).not.toContain("maximum");
  });

  it("is told to a conversation that was reopened only to be looked at", async () => {
    const { h, id } = await begun();
    await h.report(id);
    await h.endTurn(id);
    await h.sig(id, "closed");
    h.e.setGit(id, "push");
    expect(h.e.launchFor(h.w.cards[id]!)).toMatchObject({ git: "push" });
    await h.sig(id, "idle");
    h.e.instruct(id, "Push해 줘");
    await h.settle(3000);
    expect(h.w.sent.at(-1)!.text).toMatch(/not a request[\s\S]*maximum: push[\s\S]*Push해 줘/);
    await h.work(id);
    await h.report(id);
    await h.endTurn(id);
    h.e.instruct(id, "하나 더");
    await h.settle(3000);
    expect(h.w.sent.at(-1)!.text).not.toContain("maximum");
  });

  it("keeps what a lowered general limit took from the parts, and keeps the level in force when asked to", async () => {
    const { h, id, settings } = await begun("push", { task: "push" });
    await h.call(id, "task_delegate", { tasks: [part] });
    await h.work("T1.1");
    settings.policy.git = "commit";
    // What is in force is kept, not what was once allowed.
    expect(h.e.setGit(id, "commit")).toEqual({ ok: true });
    expect(h.t(id).events.at(-1)).toMatchObject({ type: "git:kept", text: "commit" });
    settings.policy.git = "push";
    h.e.setGit(id, "push");
    expect([h.t(id).policy.git, h.t("T1.1").policy.git]).toEqual(["push", "commit"]);
    expect(await h.e.askApproval(h.w.cards["T1.1"]!, PUSH)).toMatchObject({ allow: false });
  });

  it("never goes past the general limit or the one of the project, and says which", async () => {
    for (const [o, by] of [[{}, "global"], [{ project: "push" }, "project"]] as const) {
      const { h, id } = await begun(by === "global" ? "push" : "merge", o);
      expect(h.e.setGit(id, "request")).toEqual({ error: `git_cap_${by}` });
      expect(h.t(id).policy.git).toBe("commit");
      expect(h.t(id).events.at(-1)).toMatchObject({ type: "git:refused", text: `request|push|${by}` });
      expect(h.e.setGit(id, "push")).toEqual({ ok: true });
    }
  });

  it("does not reach parts that exist, but those that are made later", async () => {
    const { h, id } = await begun();
    await h.call(id, "task_delegate", { tasks: [part] });
    await h.work("T1.1");
    h.e.setGit(id, "push");
    expect(h.e.setGit("T1.1", "push")).toHaveProperty("error");
    expect(h.t("T1.1").policy.git).toBe("commit");
    expect(await h.e.askApproval(h.w.cards["T1.1"]!, PUSH)).toMatchObject({ allow: false });
    await h.call(id, "task_delegate", { tasks: [{ ...part, goal: "Build the page" }] });
    expect(h.t("T1.2").policy.git).toBe("push");
  });

  it("allows no protected operation at any level", async () => {
    const { h, id } = await begun("merge", { task: "merge" });
    for (const detail of ["git push --force origin main", "git push origin --delete work"]) expect(await h.e.askApproval(h.w.cards[id]!, { ...PUSH, detail })).toMatchObject({ allow: false });
    // Nothing the user could change would help: it does not wait for an answer.
    expect(gitOpen(h.t(id))).toBe(false);
  });
});

describe("less", () => {
  it("ends what runs with more at once, pauses the task, and goes on with less", async () => {
    const { h, id, levels } = await begun("merge", { task: "push" });
    await h.call(id, "task_delegate", { tasks: [part] });
    await h.endTurn(id);
    await h.work("T1.1");
    expect(h.e.setGit(id, "commit")).toEqual({ ok: true });
    await h.settle();
    expect(h.w.closed.sort()).toEqual([h.w.cards[id], h.w.cards["T1.1"]].sort());
    expect(h.t("T1.1")).toMatchObject({ status: "paused", statusReason: "git_lowered", session: "closed", policy: { git: "commit" } });
    expect(levels()).toEqual(["commit", "commit"]);
    h.e.resume(id);
    await h.settle(3000);
    expect(h.w.opened.at(-1)).toMatchObject({ taskId: "T1.1", sessionId: "sid-T1.1" });
    await h.work("T1.1");
    expect(await h.e.askApproval(h.w.cards["T1.1"]!, PUSH)).toMatchObject({ allow: false });
  });

  it("pauses work that only waits a moment, too: nothing is left running without a session", async () => {
    const { h, id } = await begun("merge", { task: "push" });
    h.w.turnError = { kind: "transient", text: "overloaded" };
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "running", session: "idle", statusReason: "hiccup" });
    h.e.setGit(id, "commit");
    expect(h.t(id)).toMatchObject({ status: "paused", statusReason: "git_lowered", session: "closed" });
  });

  it("loses no words that were given to a process that ends before its AI has read them", async () => {
    const { h, id } = await begun("merge", { task: "push" });
    await h.report(id);
    await h.endTurn(id);
    await h.sig(id, "closed");
    h.e.instruct(id, "색을 바꿔 줘");
    await h.settle(3000);
    expect(h.w.prompts[id]!.at(-1)).toContain("색을 바꿔 줘");
    h.e.setGit(id, "commit");
    expect(h.t(id)).toMatchObject({ status: "paused", session: "closed" });
    const before = h.w.prompts[id]!.length;
    h.e.resume(id);
    await h.settle(3000);
    expect(h.w.prompts[id]!.slice(before).join()).toContain("색을 바꿔 줘");
  });

  it("tells the lead when a part may not start any more, and ends a review nobody may do", async () => {
    const { h, id } = await begun();
    await h.call(id, "task_delegate", { tasks: [part] });
    await h.endTurn(id);
    await h.work("T1.1");
    h.e.setGit(id, "stop");
    h.e.setGit(id, "commit");
    h.e.resume(id);
    await h.settle(3000);
    expect(h.t("T1.1")).toMatchObject({ status: "blocked", statusReason: "git_policy" });
    expect(h.w.opened.at(-1)!.taskId).toBe(id);
    expect(h.w.prompts[id]!.at(-1)).toContain("T1.1");

    let checked = (_: { status: "passed"; summary: string }): void => undefined;
    const r = world({ settings: { policy: { git: "merge", qa: "always" } }, deps: { verify: () => new Promise((done) => { checked = done; }) } });
    const root = await r.start();
    await r.work(root);
    r.w.tree = { git: true, head: "h", files: { "a.ts": "2" } };
    await r.report(root);
    await r.endTurn(root);
    expect(r.t(root).status).toBe("checking");
    r.e.setGit(root, "stop");
    checked({ status: "passed", summary: "ok" });
    await r.settle(3000);
    expect(r.t(root).status).not.toBe("checking");
  });

  it("closes a session that rests without stopping the task, and a lowered general limit holds from the next message on", async () => {
    const { h, id, settings, levels } = await begun("merge", { task: "request" });
    await h.report(id);
    await h.endTurn(id);
    expect(h.t(id).status).toBe("done");
    h.e.setGit(id, "push");
    expect([h.t(id).status, h.w.closed]).toEqual(["done", [h.w.cards[id]]]);
    h.e.instruct(id, "계속");
    await h.settle(3000);
    await h.work(id);
    await h.report(id);
    await h.endTurn(id);
    settings.policy.git = "edit";
    expect(levels()).toEqual(["push", "edit"]);
    h.e.instruct(id, "더");
    await h.settle(3000);
    expect(h.w.closed).toHaveLength(2);
    expect(levels()).toEqual(["edit", "edit"]);
  });
});

it("keeps the change over a restart, under the limits of that day", async () => {
  const { h, id } = await begun();
  await h.endTurn(id);
  h.e.setGit(id, "push");
  h.e.dispose();
  for (const [git, level] of [["merge", "push"], ["commit", "commit"]] as const) {
    const again = world({ state: h.w.saved, settings: { policy: { git } } });
    again.e.instruct(id, "이어서");
    await again.settle(3000);
    expect([again.t(id).policy.git, again.t(id).sessions.at(-1)!.git]).toEqual([level, level]);
    again.e.dispose();
  }
});

it("writes down what was asked, refused, kept and changed, in the same words everywhere", async () => {
  const { h, id, settings, pushIs } = await begun("push");
  await pushIs();
  h.e.setGit(id, "commit");
  expect(gitOpen(h.t(id))).toBe(false);
  h.e.setGit(id, "merge");
  h.e.setGit(id, "push");
  expect(h.t(id).events.filter((e) => e.type.startsWith("git:")).map((e) => e.type)).toEqual(["git:blocked", "git:kept", "git:refused", "git:set"]);
  for (const e of h.t(id).events.filter((x) => x.type.startsWith("git:"))) expect(eventText(e)).not.toMatch(/task\.|\|/);
  const said = gitSummary(h.t(id), gitStanding(settings, h.t(id)));
  expect(said).not.toContain("차단");
  expect(said).toContain("현재 적용 중: 로컬 커밋까지");
  expect(said).toContain("변경 예정: Push까지");
  expect(said).toContain("공통 설정의 상한: Push까지");
});
