/** How a piece of work is done: a plain chat, quick work, a team, close review; and what goes with a chat. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { grantsFor } from "../src/shared/task-mode";
import { MAX_AI_MESSAGES } from "../src/shared/task-core";
import { world } from "./helpers/engine-world";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const change = (h: ReturnType<typeof world>, file: string, v = "1"): void => { h.w.tree = { ...h.w.tree, files: { ...h.w.tree.files, [file]: v } }; };

describe("a plain chat", () => {
  it("sends the words as they are, is answered when the turn ends, and goes on with the next words", async () => {
    const h = world();
    const id = await h.start("a.ts의 오타를 고쳐줘", { mode: "chat" });
    expect(h.w.prompts[id]![0]).toMatch(/^a\.ts의 오타를 고쳐줘/);
    expect(h.w.prompts[id]![0]).not.toContain("task_report");
    await h.work(id);
    change(h, "src/a.ts");
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "done", statusReason: "answered" });
    expect(h.t(id).qa).toEqual([]);
    expect(h.w.sent).toEqual([]);

    expect(h.e.instruct(id, "이제 b.ts도")).toEqual({ ok: true });
    await h.settle(2000);
    expect(h.t(id).status).toBe("running");
    expect(h.w.sent.at(-1)!.text).toContain("이제 b.ts도");
  });

  it("neither waits for a slot or the folder nor keeps others from them", async () => {
    const h = world({ settings: { maxParallel: 1 } });
    const work = await h.start("Work in the folder");
    const chat = await h.start("질문 하나", { mode: "chat" });
    expect(h.w.prompts[chat]).toHaveLength(1);
    await h.work(work);
    const h2 = world({ settings: { maxParallel: 1 } });
    await h2.start("질문", { mode: "chat" });
    const next = await h2.start("Work");
    expect(h2.w.prompts[next]).toHaveLength(1);
  });

  it("becomes a team when its AI hands out work, and is then finished with a report", async () => {
    const h = world();
    const id = await h.start("큰 작업", { mode: "chat" });
    await h.work(id);
    const r = await h.call(id, "task_delegate", { tasks: [{ goal: "Part A", done_criteria: ["x"], scope: ["a"] }] });
    expect(r).toMatchObject({ text: expect.stringContaining("task_report") });
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ mode: "team", status: "delegated" });
    expect(h.t(id).events.some((e) => e.type === "mode" && e.text === "ai|team")).toBe(true);
  });

  it("is told the rules once when the user makes it a team", async () => {
    const h = world();
    const id = await h.start("얘기하자", { mode: "chat" });
    await h.work(id);
    await h.endTurn(id);
    expect(h.e.setMode(id, "team")).toEqual({ ok: true });
    h.e.instruct(id, "이제 구현해줘");
    await h.settle(2000);
    expect(h.w.sent.at(-1)!.text).toContain("이제 구현해줘");
    expect(h.w.sent.at(-1)!.text).toContain("task_report");
    await h.sig(id, "working");
    h.e.instruct(id, "그리고 이것도");
    await h.sig(id, "idle");
    await h.settle(2000);
    expect(h.w.sent.at(-1)!.text).toContain("그리고 이것도");
    expect(h.w.sent.at(-1)!.text).not.toContain("task_report");
  });
});

describe("quick work", () => {
  const run = async (file: string, extra = {}): Promise<ReturnType<typeof world>> => {
    const h = world();
    const id = await h.start("고쳐줘", { mode: "quick", ...extra });
    await h.work(id);
    change(h, file);
    await h.report(id, { changed_files: [file] });
    await h.endTurn(id);
    return h;
  };
  it("is done without a reviewer when nothing about the change is risky", async () => {
    const h = await run("src/label.ts");
    expect(h.t("T1").status).toBe("done");
    expect(h.t("T1").qa.at(-1)).toMatchObject({ verdict: "skipped", reason: "lowRisk" });
    expect(h.w.opened).toHaveLength(1);
  });
  it("is reviewed where a mistake would be costly", async () => {
    const h = await run("src/auth/login.ts");
    expect(h.t("T1").status).toBe("checking");
    expect(h.w.prompts["T1.Q1"]).toHaveLength(1);
  });
  it("is not waved through when the project's own checks fail", async () => {
    const h = world({ verify: { status: "failed", summary: "1 failed" } });
    const id = await h.start("고쳐줘", { mode: "quick" });
    await h.work(id);
    change(h, "src/label.ts");
    await h.report(id, { changed_files: ["src/label.ts"] });
    expect(h.t(id).status).not.toBe("done");
    expect(h.t(id).qa.at(-1)?.reason).not.toBe("lowRisk");
  });
  it("cannot hand out work", async () => {
    const h = world();
    const id = await h.start("고쳐줘", { mode: "quick" });
    await h.work(id);
    expect(await h.call(id, "task_delegate", { tasks: [{ goal: "x", done_criteria: ["y"] }] })).toHaveProperty("error");
  });
});

describe("limits among AIs", () => {
  it("count from the user's last words, and say so where the user looks", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", { tasks: [{ goal: "Part A", done_criteria: ["x"], scope: ["a"] }] });
    const part = `${id}.1`;
    await h.work(part);
    for (let i = 0; i < MAX_AI_MESSAGES; i++) expect(await h.call(part, "task_message", { to: "lead", text: `m${i}` })).not.toHaveProperty("error");
    expect(await h.call(part, "task_message", { to: "lead", text: "more" })).toMatchObject({ error: expect.stringContaining("user last spoke") });
    expect(h.t(id).events.some((e) => e.type === "limit:messages")).toBe(true);
    await h.settle(1000);
    h.e.instruct(id, "계속해");
    await h.settle(10);
    expect(await h.call(part, "task_message", { to: "lead", text: "again" })).not.toHaveProperty("error");
  });
});

describe("allowed for the rest of a task", () => {
  const bash = (command: string) => ({ tool: "Bash", detail: command, risks: [] as never[] });
  it("asks once for a kind of call, and again for any other", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    const card = h.w.cards[id]!;
    const first = h.e.askApproval(card, bash("npm run lint"), { id: "c1", tool: "Bash", input: { command: "npm run lint" } });
    await h.settle();
    const d = h.e.decisions().find((x) => x.taskId === id)!;
    expect(d.options.map((o) => o.id)).toContain("always");
    expect(h.e.decide(d.id, { option: "always" })).toEqual({ ok: true });
    await expect(first).resolves.toMatchObject({ allow: true });
    await expect(h.e.askApproval(card, bash("npm run lint"), { id: "c2", tool: "Bash", input: { command: "npm run lint" } })).resolves.toEqual({ allow: true });
    void h.e.askApproval(card, bash("npm publish"), { id: "c3", tool: "Bash", input: { command: "npm publish" } });
    await h.settle();
    expect(h.e.decisions().filter((x) => x.taskId === id)).toHaveLength(1);
    expect(h.e.clearGrants(id)).toEqual({ ok: true });
    expect(h.t(id).grants).toBeUndefined();
  });
  it("is not offered for risky calls, nor for files outside the folder", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    const card = h.w.cards[id]!;
    void h.e.askApproval(card, { tool: "Bash", detail: "rm -rf x", risks: ["delete"] }, { id: "c1", tool: "Bash", input: { command: "rm -rf x" } });
    void h.e.askApproval(card, { tool: "Edit", detail: "/etc/hosts", risks: [] }, { id: "c2", tool: "Edit", input: { file_path: "/etc/hosts" } });
    void h.e.askApproval(card, { tool: "Edit", detail: "/p/.claude/settings.json", risks: [] }, { id: "c3", tool: "Edit", input: { file_path: "/p/.claude/settings.json" } });
    await h.settle();
    const all = h.e.decisions().filter((x) => x.taskId === id);
    expect(all.length).toBeGreaterThan(0);
    for (const d of all) expect(d.options.map((o) => o.id)).not.toContain("always");
  });
  it("covers a program with its sub-command, and nothing that runs other text", () => {
    expect(grantsFor("Bash", "cd src && git status | head -5")).toEqual(["run:git status", "run:head"]);
    expect(grantsFor("Bash", "npm run build 2>&1 | tail -3")).toEqual(["run:npm run build", "run:tail"]);
    expect(grantsFor("Bash", "node --check a.js && sed -n '1,20p' a.js")).toEqual(["run:node --check", "run:cat"]);
    expect(grantsFor("Bash", 'for f in a b; do echo "== $f"; cat "$f"; done; ls')).toEqual(["run:echo", "run:cat", "run:ls"]);
    for (const s of ["for f in a; do rm $f; done", "for f in ls; do $f; done", "bash x.sh", "node -e 'x'", "echo $(id)", "cat a > b", "env A=1 git push", "find . -delete", "sed -i s/a/b/ f", "cd .. && ls", "sudo ls", "sort -o f a", "rg --pre x a", "sed -n 'w f' a", "uniq a b", "cp a b", "constructor a", "curl https://x", "git push", "git config core.pager x", "npm install x", "git diff --output=f", "npx some-tool", "node x.js -- `id`", "echo 'a", "awk '{system(1)}'", "git -C /x push", "sh"]) expect(grantsFor("Bash", s), s).toEqual([]);
  });
});

describe("keeping chats in order", () => {
  it("renames, and deletes only what has ended", async () => {
    const h = world();
    const id = await h.start("첫 줄", { mode: "chat" });
    expect(h.e.rename(id, "  새  이름 ")).toEqual({ ok: true });
    expect(h.t(id)).toMatchObject({ title: "새 이름", named: true });
    expect(h.e.rename(id, " ")).toHaveProperty("error");
    await h.work(id);
    expect(h.e.remove(id)).toEqual({ error: "not_finished" });
    await h.endTurn(id);
    expect(h.e.remove(id)).toMatchObject({ ok: true, ids: [id] });
    expect(h.e.get(id)).toBeUndefined();
    expect(h.w.saved.tasks).toEqual([]);
    // Its number is not given to another one: links and notes elsewhere still name it.
    expect(await h.start("다음")).toBe("T2");
  });
});
