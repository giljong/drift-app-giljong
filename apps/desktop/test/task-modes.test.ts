/** How a piece of work is done: a plain chat, quick work, a team, close review; and what goes with a chat. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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
    const h = world({ deps: { changeDetails: async (_c, _f, files) => files.map((path) => ({ path, added: ["x"], removed: ["y"] })) } });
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
  it("is reviewed when nothing is known about what changed, or the project switched reviews off", async () => {
    const h = world({ settings: { projects: { "/p": { qa: "off" } } } });
    const id = await h.start("고쳐줘", { mode: "quick" });
    expect(h.t(id).policy.qa).toBe("risk");
    await h.work(id);
    change(h, "src/label.ts");
    await h.report(id, { changed_files: ["src/label.ts"] });
    expect(h.t(id).status).toBe("checking");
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

describe("changing the way in the middle", () => {
  it("goes back to a plain chat only when the work is done: nothing begun by other rules escapes them", async () => {
    const h = world();
    const id = await h.start("고쳐줘", { mode: "careful" });
    await h.work(id);
    expect(h.e.setMode(id, "chat")).toEqual({ error: "mode_later" });
    change(h, "src/auth/login.ts");
    await h.report(id, { changed_files: ["src/auth/login.ts"] });
    expect(h.t(id).status).toBe("checking");
  });
  it("tells the AI with the answer to its question, or with the reminder to report", async () => {
    const h = world();
    const id = await h.start("Pick one", { mode: "chat" });
    await h.work(id);
    await h.call(id, "task_ask", { to: "user", text: "Blue or red?", options: [{ label: "Blue" }, { label: "Red" }], recommend: "Blue", why: "w", background: "b", impact: "i" });
    await h.sig(id, "idle");
    h.e.setMode(id, "careful");
    const d = h.e.decisions().find((x) => x.taskId === id)!;
    h.e.decide(d.id, { option: d.options.find((o) => o.label === "Blue")!.id });
    await h.settle(2000);
    expect(h.w.sent.at(-1)!.text).toMatch(/Blue[\s\S]*task_report/);
    const o = world();
    const other = await o.start("해줘", { mode: "chat" });
    await o.work(other);
    o.e.setMode(other, "careful");
    await o.endTurn(other);
    await o.settle(2000);
    expect(o.w.sent.at(-1)!.text).toContain("task_report");
    expect(o.t(other).tellMode).toBeUndefined();
  });
  it("keeps the review the user chose for this one", async () => {
    const h = world({ settings: { projects: { "/p": { qa: "off" } } } });
    const id = await h.start("큰 작업", { mode: "chat", policy: { qa: "always" } });
    await h.work(id);
    await h.call(id, "task_delegate", { tasks: [{ goal: "Part A", done_criteria: ["x"], scope: ["a"] }] });
    expect(h.t(id)).toMatchObject({ mode: "team", policy: { qa: "always" } });
  });
  it("looks at every new change once it is careful", async () => {
    const h = world();
    const id = await h.start("고쳐줘", { mode: "team" });
    await h.work(id);
    change(h, "src/a.ts");
    await h.report(id, { changed_files: ["src/a.ts"] });
    await h.work(`${id}.Q1`);
    await h.pass(`${id}.Q1`);
    await h.settle(1000);
    await h.endTurn(id);
    expect(h.t(id).status).toBe("done");
    h.e.setMode(id, "careful");
    h.e.instruct(id, "README도");
    await h.settle(2000);
    await h.work(id);
    change(h, "README.md");
    await h.report(id, { changed_files: ["README.md"] });
    expect(h.t(id).qa.at(-1)).toMatchObject({ kinds: ["func"], files: ["README.md"] });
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

describe("what an allowance does not reach", () => {
  const p = "/w/app";
  const covers = (first: string, next: string): boolean => { const g = grantsFor("Bash", first, p), n = grantsFor("Bash", next, p); expect(g, first).not.toEqual([]); return n.length > 0 && n.every((x) => g.includes(x)); };
  it("asks again for another target, another flag or another script argument", () => {
    for (const [a, b] of [["make lint", "make lint release"], ["npx prettier --check src", "npx prettier --write src"], ["eslint src", "eslint --fix src"], ["vitest run", "vitest run -u"], ["node tool.js", "node tool.js reset"], ["npm test", "npm test -- --fix"], ["git commit -m 'x'", "git commit --amend -m 'x'"]] as const) expect(covers(a, b), b).toBe(false);
    for (const [a, b] of [["npx vitest run a.test.ts", "npx vitest run b.test.ts"], ["cat a.txt", `cat ${p}/src/b.txt`], ["git commit -m 'one'", 'git commit -m "two"'], ["git log main..next", "git log"], [`cd ${p} && npm test`, "npm test"]] as const) expect(covers(a, b), b).toBe(true);
  });
  it("is not offered for what lies elsewhere, holds passwords or cannot be told", () => {
    for (const s of ["cat ../.env", "cat .env", "cat /etc/passwd", "cat ~/.ssh/id_rsa", 'cat "../a b/x"', "cat src/../../x", "cat $HOME/x", 'echo "$TOKEN"', "grep x --file=/etc/x", "cat .e*", "git show HEAD:../x", "git show HEAD:.env", "for f in ../*; do cat $f; done", "cat {a,../b}", "cat key.pem", "cat \\.\\./x", "git fetch ext::sh"]) expect(grantsFor("Bash", s, p), s).toEqual([]);
  });
  it("sees where a link leads", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-link-"));
    mkdirSync(path.join(dir, "p/.claude"), { recursive: true });
    writeFileSync(path.join(dir, "secret.txt"), "x");
    writeFileSync(path.join(dir, "p/a.txt"), "x");
    // A junction exercises the same real-path boundary without Windows developer privileges.
    const windows = process.platform === "win32";
    const linked = windows ? "outside/secret.txt" : "linked.txt";
    if (windows) symlinkSync(dir, path.join(dir, "p/outside"), "junction");
    else symlinkSync("../secret.txt", path.join(dir, "p/linked.txt"));
    symlinkSync(path.join(dir, "p/.claude"), path.join(dir, "p/settings"), windows ? "junction" : "dir");
    const h = world();
    const id = await h.start("일", { cwd: path.join(dir, "p") });
    await h.work(id);
    const card = h.w.cards[id]!;
    const ask = async (tool: string, input: Record<string, string>): Promise<boolean> => {
      void h.e.askApproval(card, { tool, detail: Object.values(input)[0]!, risks: [] }, { id: JSON.stringify(input), tool, input });
      await h.settle();
      return h.e.decisions().at(-1)!.options.some((o) => o.id === "always");
    };
    expect(await ask("Edit", { file_path: "a.txt" })).toBe(true);
    expect(await ask("Edit", { file_path: "new/b.txt" })).toBe(true);
    expect(await ask("Write", { file_path: linked })).toBe(false);
    expect(await ask("Write", { file_path: "settings/settings.json" })).toBe(false);
    expect(await ask("Bash", { command: "cat a.txt" })).toBe(true);
    expect(await ask("Bash", { command: "cat " + linked })).toBe(false);
    rmSync(dir, { recursive: true });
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
    const w = await h.start("큰 일");
    await h.work(w);
    h.e.pause(w);
    expect(h.e.remove(w)).toEqual({ error: "not_finished" });
    // Its number is not given to another one: links and notes elsewhere still name it.
    expect(await h.start("다음")).toBe("T3");
  });
});
