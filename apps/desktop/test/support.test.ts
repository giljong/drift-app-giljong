import { ownCliPath, setCliPaths } from "../electron/cli-paths";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { feedbackText, logLine, readExternalOff } from "../src/shared/support";

vi.mock("electron", () => ({ app: { getAppPath: () => "/nowhere", getPath: () => "/appdata" } }));
const { readEdition } = await import("../electron/edition");
const { createSupport } = await import("../electron/support/service");
const health = await import("../electron/support/health");
const { loginStatus } = health;
const { createLog } = await import("../electron/support/log");
const { createTaskService } = await import("../electron/tasks/service");

const ORIGINAL = readEdition({});
const CUSTOM = readEdition({ drift: { appId: "app.x", name: "X" } });

describe("identity of the build", () => {
  it("leaves the original as it is", () => {
    expect(ORIGINAL).toMatchObject({ custom: false, name: "Drift", appId: "app.drift.desktop", updates: { kind: "github" } });
  });

  it("never lets a custom build look at the original's releases", () => {
    for (const updateUrl of [undefined, "", "not an address", "http://updates.example.com/x", "file:///c/x", 5])
      expect(readEdition({ drift: { appId: "app.x", name: "X", updateUrl } }).updates).toEqual({ kind: "manual" });
    expect(readEdition({ drift: { appId: "app.x", name: "X", updateUrl: "https://files.corp.example/drift/" } }).updates).toEqual({ kind: "feed", url: "https://files.corp.example/drift" });
  });

  it("shares nothing with the original in the installer", () => {
    const beta = createRequire(import.meta.url)("../electron-builder.beta.cjs");
    const yml = readFileSync(path.join(__dirname, "../electron-builder.yml"), "utf8");
    const of = (key: string): string => new RegExp(`^${key}: (.+)$`, "m").exec(yml)![1]!;
    expect(beta.appId).not.toBe(of("appId"));
    expect(beta.productName).not.toBe(of("productName"));
    expect(beta.directories.output).not.toBe("release");
    // Named and not left out: electron-builder would take the original's address from the base file.
    expect(beta.publish.url).toBe("https://github.com/giljong/drift-app-giljong/releases");
    expect(JSON.stringify(beta)).not.toContain("doob9p");
    expect(beta.extraMetadata.name).not.toBe("@drift/desktop");
    const e = readEdition(beta.extraMetadata);
    expect([e.custom, e.appId, e.name, e.updates.kind]).toEqual([true, beta.appId, beta.productName, "releases"]);
    // Without the key of the publisher, or with the original's address, it does not look for updates at all.
    const d = beta.extraMetadata.drift;
    for (const bad of [{ ...d, updateKey: "" }, { ...d, updateRepo: "doob9p/drift-app" }, { ...d, updateRepo: "x" }]) expect(readEdition({ drift: bad }).updates).toEqual({ kind: "manual" });
  });

  it("looks for updates only at the address it was built with", async () => {
    const req = createRequire(import.meta.url);
    const file = req.resolve("../electron-builder.beta.cjs");
    const { getConfig } = req("app-builder-lib/out/util/config/config");
    const publish = async (url: string): Promise<unknown> => {
      process.env.DRIFT_UPDATE_URL = url;
      delete req.cache[file];
      // As electron-builder reads it, together with the base file.
      return (await getConfig(path.dirname(file), file, null)).publish;
    };
    try {
      expect(await publish("https://files.corp.example/drift")).toEqual({ provider: "generic", url: "https://files.corp.example/drift", channel: "latest" });
      expect(await publish("")).toEqual({ provider: "generic", url: "https://github.com/giljong/drift-app-giljong/releases", channel: "latest" });
    } finally {
      delete process.env.DRIFT_UPDATE_URL;
      delete req.cache[file];
    }
  });

  it("ignores connections it does not know", () => {
    expect(readExternalOff(["creatures", "everything"])).toEqual(["creatures"]);
    expect(readExternalOff("updates")).toEqual([]);
  });
});

describe("sign-in of the AI tools", () => {
  it("reads the tools' own answers", () => {
    expect(loginStatus("claude", { code: 0, text: '{ "loggedIn": true, "email": "a@b.c" }' })).toBe("in");
    expect(loginStatus("claude", { code: 1, text: '{ "loggedIn": false }' })).toBe("out");
    expect(loginStatus("codex", { code: 0, text: "Logged in using ChatGPT" })).toBe("in");
    expect(loginStatus("codex", { code: 1, text: "Not logged in" })).toBe("out");
    expect(loginStatus("cursor", { code: null, text: "" })).toBe("unknown");
  });
});

describe("error log", () => {
  it("keeps no secrets, addresses or home folder", () => {
    const line = logLine('Error at C:\\Users\\kim\\proj\\a.ts and "C:\\\\Users\\\\kim\\\\x" c:/users/kim/y\napi_key=abcdef123456 kim@corp.example', "C:\\Users\\kim");
    expect(line).toBe('Error at ~\\proj\\a.ts and "~\\\\x" ~/y ⏎ api_key=[hidden] [mail]');
    expect(logLine("/home/kim/x", "/home/kim")).toBe("~/x");
  });

  it("is quick with long text that has no spaces", () => {
    const from = performance.now();
    expect(logLine(`${"x".repeat(200_000)} kim@corp.example`, "/home/kim")).toHaveLength(1000);
    expect(logLine("a.kim+x@corp.example, <lee@corp.example>", "/home/kim")).toBe("[mail], <[mail]>");
    expect(performance.now() - from).toBeLessThan(1000);
  });

  it("does not grow without end", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-log-"));
    const log = createLog(() => dir);
    for (let i = 0; i < 1500; i++) log.add("t", "x".repeat(900));
    expect(readdirSync(dir).sort()).toEqual(["app.log", "app.log.1"]);
    log.add("t", "the last one");
    expect(log.tail(200)).toMatch(/the last one\n$/);
  });
});

describe("support service", () => {
  let dir: string;
  let original: string;
  const team = { view: vi.fn(), change: vi.fn() };
  const calls: string[] = [];
  let picked: string | null = null;
  let tool: (a: string) => string | null = () => null;
  const start = (edition = CUSTOM) => {
    const handlers = new Map<string, (e: unknown, ...a: any[]) => any>();
    const s = createSupport({
      dataDir: () => path.join(dir, "drift"), edition, originalDir: original, version: "1.0.0", os: "win32", locale: () => "en",
      log: createLog(() => path.join(dir, "logs")), findTool: (a) => tool(a), pickTool: async () => picked, forgetPath: () => { calls.push("path"); }, toolsChanged: () => { calls.push("changed"); }, env: () => process.env, secretsAvailable: async () => true,
      workFolder: () => path.join(dir, "docs", "Drift"), team: team as never, taskCounts: () => ({ done: 2 }), capture: async () => null,
      savePath: async () => path.join(dir, "out.zip"), reveal: () => {}, openLicenses: () => {}, relaunch: () => { calls.push("relaunch"); },
    });
    s.registerIpc({ handle: (n: string, fn: never) => handlers.set(n, fn), on: () => {} } as never);
    return { ...s, ask: (name: string, p?: unknown) => handlers.get(`support:${name}`)!({}, p) };
  };
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "drift-support-"));
    original = path.join(dir, "original");
    calls.length = 0;
    picked = null;
    tool = () => null;
    setCliPaths({});
    team.change.mockReset().mockReturnValue({ ok: true, waiting: false });
    team.view.mockReset().mockReturnValue({ server: null, user: null, link: { state: "off" }, workspaces: [] });
  });

  it("opens the guide once, and only on a new installation", () => {
    // As main.ts does it: the task service is already up, and has written files of its own.
    const tasks = createTaskService({ dataDir: () => path.join(dir, "drift"), agentInstalled: () => false, hosts: () => [], shellEnv: () => ({}), send: () => true, team: { noteTasks: () => {} } } as never);
    const a = start();
    expect(a.ask("state").guide).toBe(true);
    tasks.dispose();
    expect(start().ask("state").guide).toBe(true); // closed half-way
    a.ask("guide-done");
    expect(start().ask("state").guide).toBe(false);

    for (const kept of ["settings.json", "board.json", "tasks/state.json"]) {
      dir = mkdtempSync(path.join(os.tmpdir(), "drift-support-"));
      mkdirSync(path.join(dir, "drift", "tasks"), { recursive: true });
      writeFileSync(path.join(dir, "drift", kept), "{}");
      expect(start().ask("state").guide, kept).toBe(false);
    }
  });

  it("직접 선택한 CLI의 정책 차단 사유와 종료 코드만 전달하고 경로는 저장하지 않는다", async () => {
    const a = start();
    picked = path.join(dir, "cursor-agent.exe");
    const probe = vi.spyOn(health, "answerOf").mockResolvedValueOnce({ code: 1, issue: "policy", text: "비공개 오류 원문" });
    try {
      const result = await a.ask("tool-path", { agent: "cursor" });
      expect(result).toMatchObject({ error: "not_tool", issue: "policy", exitCode: 1 });
      expect(JSON.stringify(result)).not.toContain("비공개 오류 원문");
      expect(calls).not.toContain("changed");
    } finally { probe.mockRestore(); }
  });

  it.skipIf(process.platform === "win32")("takes a tool's program from the user, but only one that answers", async () => {
    const a = start();
    tool = (x) => ownCliPath(x as "codex");
    picked = path.join(dir, "codex");
    writeFileSync(picked, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    expect((await a.ask("tool-path", { agent: "codex" })).error).toBe("not_tool");
    expect(ownCliPath("codex")).toBeNull();
    writeFileSync(picked, "#!/bin/sh\necho codex-cli 1.2.3\n", { mode: 0o755 });
    const r = await a.ask("tool-path", { agent: "codex" });
    expect(r.tools.find((x: { agent: string }) => x.agent === "codex")).toMatchObject({ installed: true, version: "1.2.3", own: true, path: picked });
    setCliPaths({});
    start(); // the next run knows it
    expect(ownCliPath("codex")).toBe(picked);
    await a.ask("tool-path", { agent: "codex", clear: true });
    expect(ownCliPath("codex")).toBeNull();
  });

  it("다시 확인할 때만, 빠진 도구가 있으면 PATH를 새로 읽고 OpenCode의 설치와 로그인 상태를 구분한다", async () => {
    const a = start();
    const row = async (again: boolean) => (await a.ask("tools", again)).find((x: { agent: string }) => x.agent === "opencode");
    expect(await row(false)).toMatchObject({ installed: false, version: "", login: "unknown" });
    expect(calls).not.toContain("path");
    // A local executable stands in only for the CLI's --version response.
    tool = agent => agent === "opencode" ? process.execPath : null;
    expect(await row(true)).toMatchObject({ installed: true, version: process.versions.node, login: "unknown" });
    expect(calls).toEqual(["path", "changed"]);
  });

  it("copies the original's data without what belongs to the other app", () => {
    for (const d of ["tasks", "secrets", "team"]) mkdirSync(path.join(original, d), { recursive: true });
    for (const f of ["board.json", "settings.json", "tasks/T1.json", "secrets/key", "team/account.json"]) writeFileSync(path.join(original, f), f);
    const s = start();
    expect(s.ask("state").canImport).toBe(true);
    expect(s.ask("import")).toEqual({ ok: true });
    expect(readdirSync(path.join(dir, "drift")).sort()).toEqual(["board.json", "settings.json", "support.json", "tasks"]);
    expect(readdirSync(original).sort()).toEqual(["board.json", "secrets", "settings.json", "tasks", "team"]);
    expect(calls).toEqual(["relaunch"]);
    // After the guide there is work of this app's own that must not be overwritten.
    s.ask("guide-done");
    expect(s.ask("import")).toEqual({ error: "not_found" });
  });

  it("follows the user's switch, and the organisation's over it", () => {
    const s = start();
    expect(s.allowed("updates")).toBe(true);
    s.ask("external", { id: "updates", on: false });
    expect([s.allowed("updates"), s.allowed("creatures")]).toEqual([false, true]);
    expect(start().allowed("updates")).toBe(false);
    const locked = start({ ...CUSTOM, off: ["creatures"] });
    locked.ask("external", { id: "creatures", on: true });
    expect(locked.allowed("creatures")).toBe(false);
    expect(locked.ask("state").external.creatures).toEqual({ on: false, locked: true });
  });

  it("keeps a report here and attaches only what was asked for", async () => {
    const s = start();
    const png = Buffer.from("picture").toString("base64");
    const input = { kind: "bug", title: " Button does nothing ", body: "I pressed it", screen: "Tasks", screenshot: false, diagnostics: true };
    const f = await s.ask("feedback-add", { input, screenshot: png, diagnostics: "log" });
    expect(f).toMatchObject({ title: "Button does nothing", files: ["diagnostics.txt"], state: "new" });
    expect(team.change).not.toHaveBeenCalled();
    expect(await s.ask("feedback-export", f.id)).toBe(true);
    const zip = unzipSync(readFileSync(path.join(dir, "out.zip")));
    expect(Object.keys(zip).sort()).toEqual(["diagnostics.txt", "report.json", "report.txt"]);
    expect(strFromU8(zip["report.txt"]!)).toContain("Screen: Tasks");
    expect(s.ask("feedback-state", { id: f.id, state: "done" })[0].state).toBe("done");
    expect(s.ask("feedback-remove", "../..")).toHaveLength(1);
    expect(s.ask("feedback-remove", f.id)).toEqual([]);
    expect(await s.ask("feedback-add", { input: { ...input, title: " " } })).toEqual({ error: "bad_request" });
  });

  it("turns a report into one team task and shows that task's state", async () => {
    const s = start();
    const f = await s.ask("feedback-add", { input: { kind: "idea", title: "Darker", body: "", screen: "Board", screenshot: true, diagnostics: false }, screenshot: "cA==" });
    expect(s.ask("feedback-team", { id: f.id, workspaceId: "w", projectId: "p" })).toEqual({ ok: true });
    const [task, files] = team.change.mock.calls.map((c) => c[0]);
    expect(task).toMatchObject({ kind: "task", workspaceId: "w", body: { title: "[Idea] Darker", projectId: "p" } });
    expect(files).toMatchObject({ kind: "result", taskId: task.body.id, agent: null });
    expect(files.files.map((x: string) => path.basename(x))).toEqual(["screen.png"]);
    expect(s.ask("feedback")[0].teamState).toBe("waiting");
    team.view.mockReturnValue({ workspaces: [{ id: "w", tasks: [{ id: task.body.id, number: 4, status: "review" }] }] });
    expect(s.ask("feedback")[0].teamState).toBe("review");
    expect(s.ask("feedback-team", { id: f.id, workspaceId: "w", projectId: null })).toEqual({ error: "bad_request" });
  });

  it("shows states and numbers in the diagnostics, not names or folders", async () => {
    const text = await start().ask("diagnostics");
    expect(text).toContain("X 1.0.0");
    expect(text).toContain("tasks: done 2");
    expect(text).not.toContain(dir);
  });
});

it("writes a report as plain text", () => {
  expect(feedbackText({ body: "", screen: "", app: { name: "X", version: "1", os: "mac", locale: "ko" } }, { screen: "S", app: "A" })).toBe("S: -\nA: X 1 · mac");
});
