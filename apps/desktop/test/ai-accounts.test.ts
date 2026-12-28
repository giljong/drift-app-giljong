import path from "node:path";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { loginOf } from "../electron/support/health";
import { describe, expect, it, vi } from "vitest";
import { accountEnv, createAiAccounts, loginChecks } from "../electron/ai-accounts";
import { buildTaskLaunch } from "../electron/tasks/launch";
import { accountKey, aiAccountsOf, normalizeSettings, settingsFor, settingsFromDisk, type AiAccount, type AgentProfile } from "../src/shared/task-core";
import { pickAccountSuccessor, preferredHome } from "../src/shared/ai-accounts";
import { mergeSettings } from "../src/shared/settings-merge";
import { accountPanel, openProvider, profileFromCard } from "../src/renderer/ai-accounts";

vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(), spawn: vi.fn(),
}));

function mockCli() {
  const logged = new Set<string>();
  const folders = new Set<string>();
  const env = { ANTHROPIC_API_KEY: "비밀", OPENAI_API_KEY: "비밀" };
  const registered: AiAccount[] = [];
  const api = createAiAccounts({
    dataDir: path.resolve("모의 데이터"), env: () => env, find: a => a, registered: () => registered,
    make: async dir => { folders.add(dir); }, exists: async dir => folders.has(dir),
    run: async (cli, args, child) => {
      expect(child.ANTHROPIC_API_KEY).toBeUndefined();
      expect(child.OPENAI_API_KEY).toBeUndefined();
      const home = child[cli === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"] || "기본";
      if (args.at(-1) === "login") logged.add(home);
      if (args.at(-1) === "logout") logged.delete(home);
      const ok = logged.has(home);
      return { code: ok || args.at(-1) !== "status" ? 0 : 1, text: cli === "claude"
        ? JSON.stringify({ loggedIn: ok, email: "mock@example.org", subscriptionType: "pro", token: "비밀" })
        : ok ? "Logged in using ChatGPT" : "Not logged in" };
    },
  });
  return { api, logged, folders, registered, env };
}

describe("AI 계정", () => {
  it("실행 실패와 시간 초과 직전의 일부 출력을 미로그인으로 판정하지 않는다", async () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
    vi.mocked(spawn).mockImplementationOnce(() => { throw new Error("실행 실패"); })
      .mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
    vi.useFakeTimers();
    try {
      expect(await loginOf("claude", "모의.exe", {})).toBe("unknown");
      const waiting = loginOf("claude", "모의.exe", {});
      child.stdout.write('{"loggedIn":false}');
      await vi.advanceTimersByTimeAsync(12000);
      expect(await waiting).toBe("unknown");
      expect(child.kill).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it.each([
    [null, '{"loggedIn":false}', "failed"],
    [2, '{"loggedIn":false}', "failed"],
    [1, "실행 오류", "failed"],
    [0, '{"loggedIn":false', "unknown"],
    [0, '진단\r\n{"loggedIn":true}', "in"],
  ] as const)("기본·기존 폴더에서 종료 코드 %s 및 응답 %s 확인 후 불필요한 로그인을 막는다", async (code, text, state) => {
    const run = vi.fn().mockResolvedValue({ code, text });
    const api = createAiAccounts({ dataDir: "", env: () => ({}), find: a => a, registered: () => [], exists: async () => true, run });
    const configDir = path.resolve("개인 계정");
    expect(await api.request({ action: "login", agent: "claude" })).toEqual({ state });
    expect(await api.request({ action: "create", agent: "claude", configDir })).toEqual({ state, configDir });
    expect(run.mock.calls.map(c => c[1])).toEqual([["auth", "status"], ["auth", "status"]]);
    expect(run.mock.calls.map(c => c[2].CLAUDE_CONFIG_DIR)).toEqual([undefined, configDir]);
  });

  it("기본 환경에서 쓰는 폴더를 별도 계정으로 다시 등록하지 않는다", async () => {
    const configDir = path.resolve("기본 폴더");
    const run = vi.fn();
    const api = createAiAccounts({ dataDir: "", env: () => ({ CLAUDE_CONFIG_DIR: configDir }), find: a => a,
      registered: () => [], exists: async () => true, run });
    expect(await api.request({ agent: "claude", action: "create", configDir: configDir + path.sep })).toEqual({ state: "failed" });
    expect(run).not.toHaveBeenCalled();
  });

  it("미로그인 확인 후 로그인 도중 취소하고 같은 별도 폴더로 재시도한다", async () => {
    const configDir = path.resolve("별도 폴더");
    const out = { code: 1, text: '{"loggedIn":false}' };
    const run = vi.fn().mockResolvedValueOnce(out)
      .mockImplementationOnce((_cli, _args, _env, _ms, signal) =>
        new Promise(resolve => signal.addEventListener("abort", () => resolve({ code: null, text: "" }))))
      .mockResolvedValueOnce(out).mockResolvedValueOnce({ code: 0, text: "" })
      .mockResolvedValueOnce({ code: 0, text: '{"loggedIn":true}' });
    const api = createAiAccounts({ dataDir: "", env: () => ({}), find: a => a, registered: () => [], exists: async () => true, run });
    const req = { action: "create", agent: "claude", configDir } as const;
    const waiting = api.request(req);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    await api.request({ action: "cancel" });
    expect(await waiting).toEqual({ state: "cancelled", configDir });
    expect(await api.request(req)).toEqual({ state: "in", configDir });
    expect(run.mock.calls.map(c => c[1][1])).toEqual(["status", "login", "status", "login", "status"]);
    expect(run.mock.calls.every(c => c[2].CLAUDE_CONFIG_DIR === configDir)).toBe(true);
  });
  it("계정 카드에서 명시적으로 재로그인하고 취소 후 재시도하면 기존 로그인을 유지한다", async () => {
    const handlers = new Map<string, (event: unknown) => void>();
    const el = {
      innerHTML: "", querySelector: () => null,
      addEventListener: (name: string, fn: (event: unknown) => void) => handlers.set(name, fn),
    };
    vi.stubGlobal("document", { createElement: () => el });
    try {
      const run = vi.fn(async (_cli, args, _env, _ms, signal) => {
        if (args[1] === "login") return new Promise<{ code: null; text: string }>(resolve =>
          signal.addEventListener("abort", () => resolve({ code: null, text: "" })));
        return { code: 0, text: '{"loggedIn":true}' };
      });
      const api = createAiAccounts({ dataDir: "", env: () => ({}), find: a => a, registered: () => [], run });
      const panel = accountPanel({ aiAccount: api.request } as Parameters<typeof accountPanel>[0], vi.fn(), vi.fn());
      const settings = normalizeSettings({});
      const rows = aiAccountsOf(settings);
      const row = rows.findIndex(a => a.agent === "claude" && !a.configDir);
      panel.show(settings, {});
      await panel.refresh([rows[row]]);
      const click = (act: string) => handlers.get("click")!({ target: { closest: () => ({
        dataset: { act }, closest: () => ({ dataset: { row: String(row) } }),
      }) } });
      click("login");
      expect(run.mock.calls[1][1]).toEqual(["auth", "login"]);
      click("cancel");
      await vi.waitFor(() => expect(el.innerHTML).toContain('data-act="retry"'));
      const before = run.mock.calls.length;
      click("retry");
      await vi.waitFor(() => expect(el.innerHTML).not.toContain('data-act="cancel"'));
      expect(run.mock.calls[before][1]).toEqual(["auth", "status"]);
      expect(run.mock.calls.filter(c => c[1][1] === "login")).toHaveLength(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it("외부 API 네 종류만 연결 화면으로 전달하고 로그인 공급자는 제외한다", () => {
    const target = new EventTarget();
    const received: string[] = [];
    target.addEventListener("drift:add-provider", e => received.push((e as CustomEvent<string>).detail));
    vi.stubGlobal("document", target);
    try {
      const providers = ["deepseek", "openrouter", "ollama", "custom"];
      for (const id of providers) expect(openProvider(id)).toBe(true);
      for (const id of ["claude", "codex", "gemini", "unknown"]) expect(openProvider(id)).toBe(false);
      expect(received).toEqual(providers);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each(["claude", "codex"] as const)("%s 계정 카드에서 여러 프로필을 추가해도 계정과 수동 배정 정책을 유지한다", agent => {
    const account: AiAccount = { agent, configDir: "개인 작업 폴더", label: "가".repeat(60), preferred: false, allowSwitch: false, priority: 1 };
    const first = profileFromCard(account, []);
    const second = profileFromCard(account, [first]);
    const saved = normalizeSettings({ profiles: [first, second] });
    expect(first.id).not.toBe(second.id);
    expect(saved.profiles[0]!.label).not.toBe(saved.profiles[1]!.label);
    for (const p of saved.profiles.slice(0, 2)) {
      expect(accountKey(p)).toBe(accountKey(account));
      expect(p.auto).toBe(false);
    }
  });
  it("윈도우의 대소문자가 다른 환경변수도 계정 폴더와 섞이지 않는다", () => {
    const dir = path.resolve("한글 사용자", "개인 계정");
    const base = { Claude_Config_Dir: "회사", Anthropic_Api_Key: "비밀", Path: "도구" };
    expect(accountEnv(base, "claude", dir)).toEqual({ CLAUDE_CONFIG_DIR: dir, Path: "도구" });
    expect(base.Claude_Config_Dir).toBe("회사");
  });
  it("기본 Claude가 로그아웃돼도 별도 로그인 프로필은 배정하고 같은 폴더는 한 번만 조회한다", async () => {
    const main: AgentProfile = { id: "claude", agent: "claude", runtime: { kind: "local" }, label: "기본" };
    const personal = { ...main, id: "personal", configDir: "개인 폴더" };
    const api = { ...main, id: "api", connection: "deepseek" };
    const profiles = [main, personal, { ...personal, id: "review", model: "other" }, api];
    const probe = vi.fn(async (_: string, dir?: string) => !dir);
    const cache = loginChecks(probe, vi.fn());
    await cache.check(profiles);
    await cache.check(profiles);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(profiles.map(cache.isOut)).toEqual([true, false, false, false]);
    probe.mockImplementation(async (_, dir) => !!dir);
    await cache.check(profiles, 0);
    expect(profiles.map(cache.isOut)).toEqual([false, true, true, false]);
  });
  it("조회 예외가 발생하면 직전 로그인과 미로그인 판정을 모두 보존한다", async () => {
    const p = normalizeSettings({}).profiles.find(p => p.agent === "claude")!;
    const profiles = [p, { ...p, id: "개인", configDir: path.resolve("개인") }];
    const probe = vi.fn(async (_agent: string, dir?: string) => !dir);
    const cache = loginChecks(probe, vi.fn());
    await cache.check(profiles);
    probe.mockRejectedValue(new Error("상태 확인 실패"));
    await cache.check(profiles, 0);
    expect(profiles.map(cache.isOut)).toEqual([true, false]);
  });
  it("재로그인 전의 늦은 상태 응답이 새 로그인 결과를 덮어쓰지 않는다", async () => {
    const p = normalizeSettings({}).profiles.find(p => p.agent === "claude")!;
    let finish!: (out: boolean) => void;
    const probe = vi.fn(async () => false).mockImplementationOnce(() => new Promise<boolean>(r => { finish = r; }));
    const cache = loginChecks(probe, vi.fn());
    const slow = cache.check([p]);
    await cache.check([p], 0);
    finish(true);
    await slow;
    expect(cache.isOut(p)).toBe(false);
  });
  it.each(["claude", "codex"] as const)("%s 두 계정의 등록·실행·로그아웃과 재시작을 분리한다", async agent => {
    const { api, folders, registered, env } = mockCli();
    const profiles: AgentProfile[] = [];
    for (const label of ["업무", "개인"]) {
      const result = await api.request({ agent, action: "create" });
      expect(result.state).toBe("in");
      expect(JSON.stringify(result)).not.toContain("비밀");
      if (agent === "claude") expect(result).toMatchObject({ email: "mock@example.org", plan: "pro" });
      else expect(result.email).toBeUndefined();
      const configDir = result.configDir!;
      expect(folders.has(configDir)).toBe(true);
      registered.push({ agent, label, configDir, preferred: false, allowSwitch: false, priority: 2 });
      profiles.push({ agent, label, id: label, configDir, runtime: { kind: "local" } });
    }
    expect(folders.size).toBe(2);
    const base = normalizeSettings({});
    const saved = mergeSettings(base, base, { ...base, profiles, aiAccounts: registered });
    const restarted = settingsFromDisk(JSON.parse(JSON.stringify(saved)), []);
    for (const p of profiles) {
      const profile = restarted.profiles.find(x => x.id === p.id)!;
      const spec = { agent, profile, env: {}, permission: "cli", readDirs: [], addDirs: [] } as unknown as Parameters<typeof buildTaskLaunch>[0];
      const launch = buildTaskLaunch(spec, "모의");
      expect(launch.env[agent === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"]).toBe(p.configDir);
      expect(spec.env).toEqual({});
    }
    const first = profiles[0].configDir;
    expect(await api.request({ action: "logout", agent, configDir: first })).toEqual({ state: "out" });
    expect((await api.request({ action: "status", agent, configDir: profiles[1].configDir })).state).toBe("in");
    expect((await api.request({ action: "status", agent })).state).toBe("out");
    expect(env.OPENAI_API_KEY).toBe("비밀");
    expect(folders.size).toBe(2);
    expect((await api.request({ action: "login", agent, configDir: first })).state).toBe("in");
  });

  it("기존 프로필의 폴더를 공유하고 다른 공급자와 비밀 필드를 제외한다", () => {
    const profiles = ["가", "나"].map(id => ({ id, agent: "codex", configDir: "/한글 경로" }));
    const s = normalizeSettings({ profiles: [...profiles, { id: "다", agent: "gemini", configDir: "/기존" }] });
    expect(aiAccountsOf(s)).toHaveLength(3);
    expect(s.profiles[2].configDir).toBe("/기존");
    expect(normalizeSettings(s)).toEqual(s);
    expect(JSON.stringify(normalizeSettings({ aiAccounts: [{ agent: "claude", token: "비밀" }] }))).not.toContain("비밀");
  });

  it("기본 로그인과 고급 폴더를 감지하고 연결 해제 후에도 기존 로그인과 폴더를 유지한다", async () => {
    const { api, folders, logged } = mockCli();
    const dir = path.resolve("기존 계정 한글");
    folders.add(dir);
    logged.add(dir);
    logged.add("기본");
    expect((await api.request({ action: "status", agent: "claude" })).state).toBe("in");
    expect(await api.request({ action: "create", agent: "claude", configDir: dir })).toMatchObject({ state: "in", configDir: dir });
    const s = normalizeSettings({ aiAccounts: [{ agent: "claude", label: "업무", configDir: dir, allowSwitch: true, priority: 4 }] });
    const again = settingsFromDisk(JSON.parse(JSON.stringify(s)), []);
    expect(again.aiAccounts).toContainEqual(expect.objectContaining({ label: "업무", configDir: dir, priority: 4, allowSwitch: true }));
    const unlinked = normalizeSettings({ ...again, aiAccounts: aiAccountsOf(again).filter(a => a.configDir !== dir) });
    expect(aiAccountsOf(unlinked).some(a => a.configDir === dir)).toBe(false);
    expect(folders.has(dir)).toBe(true);
    expect(logged.has(dir)).toBe(true);
  });

  it("로그인 명령이 성공해도 상태 확인이 실패하면 등록하지 않는다", async () => {
    const run = vi.fn().mockResolvedValueOnce({ code: 0, text: "비밀" }).mockResolvedValueOnce({ code: 1, text: "Not logged in" });
    const api = createAiAccounts({ dataDir: "모의", env: () => ({}), find: a => a, registered: () => [], make: async () => {}, run });
    const result = await api.request({ action: "create", agent: "codex" });
    expect(result.state).toBe("failed");
    expect(run.mock.calls.map(c => c[1])).toEqual([["login"], ["login", "status"]]);
    expect(JSON.stringify(result)).not.toContain("비밀");
  });

  it("명시한 같은 서비스 후보만 우선순위와 한도 및 시도 이력에 따라 선택한다", () => {
    const s = normalizeSettings({ profiles: ["가", "나", "다"].map(id => ({ id, agent: "codex", configDir: "/" + id })) });
    const [a, b, c] = s.profiles;
    s.policy.handoff = "auto";
    const pick = (tried = new Set<string>()) => pickAccountSuccessor(s, a, {}, 1, () => true, tried);
    expect(pick()).toBeUndefined();
    s.aiAccounts = aiAccountsOf(s).map(r => ({ ...r, preferred: r.configDir === c.configDir, allowSwitch: !!r.configDir || r.agent === "claude", priority: r.configDir === c.configDir ? 1 : 2 }));
    expect(preferredHome(s, "codex")).toEqual({ configDir: c.configDir });
    expect(pick()).toBe(c);
    expect(pick(new Set([accountKey(c)]))).toBe(b);
    expect(pickAccountSuccessor(s, a, { [accountKey(c)]: { at: 0, limitedUntil: 30 } }, 1, p => p !== b, new Set())).toBeUndefined();
    expect(pickAccountSuccessor(s, { ...a, connection: "api" }, {}, 1, () => true, new Set())).toBeUndefined();
  });

  it("프로젝트의 대기 정책과 자동 사용 거부를 우선하고 이전 계정으로 돌아가지 않는다", () => {
    const s = normalizeSettings({ policy: { handoff: "auto" }, profiles: ["가", "나"].map(id => ({ id, agent: "claude", configDir: "/" + id })) });
    s.aiAccounts = aiAccountsOf(s).map(a => ({ ...a, allowSwitch: !!a.configDir }));
    s.projects["모의"] = { policy: { handoff: "wait" } };
    const [a, b] = s.profiles;
    const tried = new Set([accountKey(a)]);
    expect(pickAccountSuccessor(settingsFor(s, "모의"), a, {}, 1, () => true, tried)).toBeUndefined();
    expect(pickAccountSuccessor(s, a, {}, 1, () => true, tried)).toBe(b);
    expect(pickAccountSuccessor(s, b, {}, 1, () => true, tried)).toBeUndefined();
    b.auto = false;
    expect(pickAccountSuccessor(s, a, {}, 1, () => true, tried)).toBeUndefined();
  });

  it("인증 취소와 실패 시 원문을 숨기고 재시도를 허용한다", async () => {
    const run = vi.fn().mockImplementationOnce((_cli, _args, _env, _ms, signal) =>
      new Promise(resolve => signal.addEventListener("abort", () => resolve({ code: null, text: "비밀" }))))
      .mockRejectedValueOnce(new Error("비밀")).mockResolvedValue({ code: 0, text: "Logged in" });
    const api = createAiAccounts({ dataDir: "", env: () => ({}), find: a => a, registered: () => [], run });
    const req = { agent: "codex", action: "login" } as const;
    const waiting = api.request(req);
    expect((await api.request(req)).state).toBe("busy");
    await api.request({ action: "cancel" });
    expect(await waiting).toEqual({ state: "cancelled" });
    expect(await api.request(req)).toEqual({ state: "failed" });
    expect(await api.request(req)).toEqual({ state: "in" });
    expect(await api.request({ ...req, action: "logout", configDir: "/미등록" })).toEqual({ state: "failed" });
  });
});
