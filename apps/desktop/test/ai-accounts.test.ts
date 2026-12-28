import path from "node:path";
import os from "node:os";
import { mkdtemp, mkdir, symlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createLocalPty } from "../../../packages/host-local/src/index";
import { spawn as ptySpawn } from "node-pty";
vi.mock("node-pty", () => ({ spawn: vi.fn(() => ({ onData: vi.fn(), onExit: vi.fn() })) }));
import { loginOf } from "../electron/support/health";
import { describe, expect, it, vi } from "vitest";
import { accountEnv, createAiAccounts, loginChecks } from "../electron/ai-accounts";
import { buildTaskLaunch } from "../electron/tasks/launch";
import { accountKey, aiAccountsOf, normalizeSettings, settingsFor, settingsFromDisk, type AiAccount, type AgentProfile } from "../src/shared/task-core";
import { pickAccountSuccessor, preferredHome } from "../src/shared/ai-accounts";
import { mergeSettings } from "../src/shared/settings-merge";
import { accountProfiles, nextAlias, accountPanel, openProvider, profileFromCard } from "../src/renderer/ai-accounts";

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
  it.each(["claude", "codex"] as const)("%s 기본 폴더를 가리키는 기존 정션이 있으면 양쪽에서 인증 변경을 막는다", async agent => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "기본 계정 "));
    const home = path.join(dir, "기본");
    const alias = path.join(dir, "별도");
    await mkdir(home);
    await symlink(home, alias, "junction");
    const registered = [{ agent, configDir:alias, label:"별도", preferred:false, allowSwitch:false, priority:1 }];
    const env = () => ({ [agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"]: home });
    let loggedIn = true;
    const run = vi.fn(async (_cli: string, args: string[]) => {
      if (args.at(-1) === "logout") {
        loggedIn = false;
        return { code: 0, text: "" };
      }
      return { code: loggedIn ? 0 : 1, text: agent === "claude" ? JSON.stringify({loggedIn}) : loggedIn ? "Logged in using ChatGPT" : "Not logged in" };
    });
    const api = createAiAccounts({ dataDir: dir, env, find: a => a, registered: () => registered, run });
    const status = () => api.request({action:"status", agent, configDir:alias});
    expect((await status()).state).toBe("in");
    run.mockClear();
    for (const configDir of [undefined, alias]) {
      expect((await api.request({action:"logout", agent, configDir})).state).toBe("failed");
      expect((await api.request({action:"login", agent, configDir, reauthenticate:true})).state).toBe("failed");
    }
    expect(run).not.toHaveBeenCalled();
    expect((await status()).state).toBe("in");
    registered.pop();
    expect((await api.request({action:"logout", agent})).state).toBe("out");
  });
  it("정션으로 등록된 계정의 중복 연결과 별칭 로그아웃을 막는다", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "계정 연결 "));
    const home = path.join(dir, "회사");
    const alias = path.join(dir, "개인");
    await mkdir(home);
    await symlink(home, alias, "junction");
    const registered = [home, alias].map(configDir => ({ agent: "claude" as const, configDir, label: "시험", preferred:false, allowSwitch:false, priority:1 }));
    const run = vi.fn();
    const api = createAiAccounts({ dataDir: dir, env: () => ({}), find: a => a, registered: () => registered.slice(0, 1), run });
    expect(await api.request({action:"create", agent:"claude", configDir:alias})).toEqual({state:"failed",reason:"duplicate"});
    const old = createAiAccounts({ dataDir: dir, env: () => ({}), find: a => a, registered: () => registered, run });
    expect(await old.request({action:"logout", agent:"claude", configDir:alias})).toEqual({state:"failed",reason:"duplicate"});
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["claude", "codex"] as const)("%s 기본 계정 로그인은 같은 시도의 공식 페이지만 열고 코드 입력을 구분한다", async agent => {
    const openLogin = vi.fn().mockResolvedValue(undefined);
    const write = vi.fn().mockReturnValue(true);
    const host = agent === "claude" ? "claude.ai" : "auth.openai.com";
    const url = "https://" + host + "/oauth/authorize?client_id=test&state=demo";
    const api = createAiAccounts({ dataDir:"", env:()=>({}), registered:()=>[], find:a=>a, openLogin,
      run: async (_, args, env, ms, signal, capture, interact) => {
        expect(capture).toBe(false);
        interact!("https://test.invalid/authorize?client_id=t&state=s\n" + url.slice(0, 16), write);
        interact!(url.slice(16) + "\nPaste code here", write);
        return new Promise(resolve => signal!.addEventListener("abort", () => resolve({code:null,text:""})));
      }
    });
    const progress = vi.fn();
    const waiting = api.request({action:"login", agent, attempt:"A", reauthenticate:true}, progress);
    expect(progress).toHaveBeenLastCalledWith({attempt:"A", phase:agent === "claude" ? "needCode" : "wait", browser:true});
    expect(JSON.stringify(progress.mock.calls)).not.toContain("client_id");
    expect(await api.request({action:"cancel",attempt:"old"})).toEqual({state:"failed"});
    expect(await api.request({action:"browser", attempt:"B"})).toEqual({state:"failed"});
    expect(await api.request({action:"browser", attempt:"A"})).toEqual({state:"waiting"});
    expect(openLogin).toHaveBeenCalledWith(url);
    await api.request({action:"code", attempt:"A", code:"1234\nextra"});
    await api.request({action:"code", attempt:"A", code:"1234"});
    expect(write).toHaveBeenCalledTimes(agent === "claude" ? 1 : 0);
    await api.request({action:"cancel",attempt:"A"});
    expect(await waiting).toEqual({state:"cancelled"});
    expect(await api.request({action:"browser", attempt:"A"})).toEqual({state:"failed"});
  });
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
    expect(await api.request({ agent: "claude", action: "create", configDir: configDir + path.sep })).toEqual({ state: "failed", reason: "duplicate" });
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
  it("기본 Codex 로그인 대기 중에는 폴더 안내와 Claude 코드 입력 없이 브라우저에서 계속한다", async () => {
    let click!: (event: unknown) => void;
    const el = { innerHTML:"", querySelector:()=>null, addEventListener:(name:string, fn:typeof click) => { if (name === "click") click = fn; } };
    vi.stubGlobal("document", {createElement:()=>el});
    try {
      const run = vi.fn(async (_cli, args, _env, _ms, signal) => {
        if (args.length === 1) return new Promise<{code:null; text:string}>(resolve =>
          signal.addEventListener("abort", () => resolve({code:null,text:""})));
        return {code:1,text:"Not logged in"};
      });
      const api = createAiAccounts({ dataDir:"", env:()=>({}), find:a=>a, registered:()=>[], run });
      const panel = accountPanel({aiAccount:api.request} as Parameters<typeof accountPanel>[0], vi.fn(), vi.fn());
      const settings = normalizeSettings({});
      const rows = aiAccountsOf(settings);
      const row = rows.findIndex(a => a.agent === "codex" && !a.configDir);
      panel.show(settings, {});
      await panel.refresh([rows[row]]);
      const press = (act:string) => click({target:{closest:()=>({dataset:{act}, closest:()=>({dataset:{row:String(row)}})})}});
      press("login");
      await vi.waitFor(() => expect(run.mock.calls.some(c => c[1].length === 1)).toBe(true));
      expect(el.innerHTML).not.toContain('data-act="browser"');
      expect(el.innerHTML).not.toMatch(/data-auth-code|CLAUDE_CONFIG_DIR|CODEX_HOME|터미널|terminal/i);
      press("cancel");
      await vi.waitFor(() => expect(el.innerHTML).toContain('data-act="retry"'));
    } finally { vi.unstubAllGlobals(); }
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
      expect(el.innerHTML).not.toContain('data-act="browser"');
      expect(el.innerHTML).not.toContain("data-auth-code");
      expect(el.innerHTML).not.toMatch(/CLAUDE_CONFIG_DIR|CODEX_HOME|터미널|terminal/i);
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
      const polluted = buildTaskLaunch({...spec, env: { OpenAI_Base_Url:"https://test.invalid", ANTHROPIC_BASE_URL:"https://test.invalid" }}, "시험");
      expect(polluted.stripEnvKeys).toEqual(expect.arrayContaining(["ANTHROPIC_BASE_URL", "OPENAI_BASE_URL"]));
      expect(JSON.stringify(polluted.env)).not.toContain("test.invalid");
      vi.stubEnv("ANTHROPIC_BASE_URL", "https://test.invalid");
      vi.stubEnv("OpenAI_Base_Url", "https://test.invalid");
      try {
        createLocalPty({ env: polluted.env, stripEnvKeys: polluted.stripEnvKeys });
        const sent = vi.mocked(ptySpawn).mock.calls.at(-1)![2]!.env!;
        expect(Object.keys(sent).some(k => /^(anthropic|openai)_base_url$/i.test(k))).toBe(false);
        expect(sent[agent === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"]).toBe(p.configDir);
      } finally { vi.unstubAllEnvs(); }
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
    expect(await api.request(req)).toEqual({ state: "failed", reason: "verifyFailed" });
    expect(await api.request(req)).toEqual({ state: "in" });
    expect(await api.request({ ...req, action: "logout", configDir: "/미등록" })).toEqual({ state: "failed" });
  });
});

it("별칭을 입력하지 않아도 로그인 후 계정과 업무 프로필을 한 번에 저장한다", async () => {
  let click!: (e: unknown) => void;
  const status = { innerHTML: "", scrollIntoView: vi.fn(), textContent: "" };
  const el = {
    innerHTML: "", querySelector: (s: string) => s === "[role=status]" ? status : null,
    addEventListener: (name: string, fn: typeof click) => { if (name === "click") click = fn; },
  };
  vi.stubGlobal("document", { createElement: () => el });
  try {
    const settings = normalizeSettings({});
    const save = vi.fn((rows: AiAccount[], ensure?: AiAccount) => {
      expect(ensure?.label).toBeTruthy();
      expect(rows.at(-1)).toEqual(ensure);
      const saved = normalizeSettings({ ...settings, aiAccounts: rows, profiles: accountProfiles(ensure!, settings.profiles) });
      expect(saved.profiles.filter(p => accountKey(p) === accountKey(ensure!))).toHaveLength(1);
      expect(saved.policy).toEqual(settings.policy);
      expect(saved.projects).toEqual(settings.projects);
    });
    let report!: (event: import("../src/shared/ai-accounts").LoginProgress) => void;
    let release!: () => void;
    const cli = createAiAccounts({ dataDir: path.resolve("모의"), env: () => ({}), find: a => a, registered: () => [],
      make: async () => {}, run: async (_cli, args, _env, _ms, _signal, _capture, interact) => {
        if (args[1] === "login") {
          expect(status.innerHTML).not.toContain("data-auth-code");
          interact!("Paste code here", () => true);
          await new Promise<void>(resolve => { release = resolve; });
        }
        return { code: 0, text: '{"loggedIn":true}' };
      } });
    const bridge = {
      onLoginProgress: (fn: typeof report) => { report = fn; return () => {}; },
      aiAccount: (req: Parameters<typeof cli.request>[0]) => cli.request(req, report),
    };
    const panel = accountPanel(bridge as Parameters<typeof accountPanel>[0], save, vi.fn());
    panel.show(settings, {});
    const press = (act: string) => click({ target: { closest: () => ({ dataset: { act }, closest: () => null }) } });
    press("add");
    press("create");
    press("create");
    await vi.waitFor(() => expect(status.innerHTML).toContain("data-auth-code"));
    expect(save).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(el.innerHTML).not.toContain("data-auth-code");
  } finally { vi.unstubAllGlobals(); }
});

it.each(["claude","codex"] as const)("%s 연결 후 중복 없는 수동 기본 프로필과 명시적으로 허용한 전환", agent => {
  const a = {agent, label: nextAlias(agent, []), configDir: path.resolve("전용"), allowSwitch:false, preferred:false, priority:100};
  expect(nextAlias(agent,[a])).not.toBe(a.label);
  const profiles = accountProfiles(a, []);
  expect(profiles).toHaveLength(1);
  expect(profiles[0]).toMatchObject({agent,configDir:a.configDir,auto:false,runtime:{kind:"local"}});
  expect(profiles[0].model).toBeUndefined();
  expect(profiles[0].effort).toBeUndefined();
  profiles[0].model = "custom";
  expect(accountProfiles(a,profiles)).toBe(profiles);
  const allowed = accountProfiles(a, profiles, true);
  expect(allowed).toEqual([{...profiles[0], auto:true}]);
  expect(profiles[0].auto).toBe(false);
  expect(accountProfiles(a, allowed, true)).toBe(allowed);
});

it("브라우저 중복 열기와 취소 후 도착한 인증 결과를 무시한다", async () => {
  let finish!: () => void;
  let opened!: () => void;
  const api = createAiAccounts({dataDir:"",env:()=>({}),find:a=>a, registered:()=>[],
    openLogin: () => new Promise<void>(resolve => { opened = resolve; }),
    run:async (_cli,_args,_env,_ms,_signal,_capture,interact)=>{
      interact!("https://claude.ai/oauth/authorize?client_id=test&state=x",()=>true);
      await new Promise<void>(resolve=>{finish=resolve});
      return {code:0,text:""};
    }});
  const login = api.request({action:"login", agent:"claude", attempt:"one", reauthenticate:true});
  const open = api.request({action:"browser",attempt:"one"});
  expect(await api.request({action:"browser",attempt:"one"})).toEqual({state:"busy"});
  await api.request({action:"cancel",attempt:"one"});
  finish();
  opened();
  expect(await open).toEqual({state:"failed"});
  expect(await login).toEqual({state:"cancelled"});
});

it("계정별 연속 새로고침과 역순 응답, 실패 후 재시도를 분리한다", async () => {
  const handlers = new Map<string, (e: unknown) => void>();
  const labels = [{ innerHTML: "" }, { innerHTML: "" }];
  const cards = labels.map((status, i) => ({
    dataset: { row: String(i) }, querySelector: (s: string) => s === "[data-status]" ? status : null,
  }));
  const el = {
    innerHTML: "", querySelector: (s: string) => cards[Number(s.match(/data-row="(\d+)"/)?.[1])],
    addEventListener: (name: string, fn: (e: unknown) => void) => handlers.set(name, fn),
  };
  vi.stubGlobal("document", { createElement: () => el });
  try {
    const settings = normalizeSettings({ aiAccounts: ["A", "B"].map(configDir => ({ agent: "claude", configDir })) });
    const rows = aiAccountsOf(settings).slice(0, 2);
    const replies: Array<(email: string) => void> = [];
    const aiAccount = vi.fn(() => new Promise(resolve => replies.push(email => resolve({ state: "in", email }))));
    const state = vi.fn(async () => ({ accounts: {} }));
    const panel = accountPanel({ aiAccount, state } as unknown as Parameters<typeof accountPanel>[0], vi.fn(), vi.fn());
    panel.show(settings, {});
    const click = (i: number) => handlers.get("click")!({ target: { closest: () => ({
      dataset: { act: "refresh" }, closest: () => cards[i],
    }) } });
    const background = panel.refresh(rows);
    click(0); click(0); click(1);
    await vi.waitFor(() => expect(replies).toHaveLength(4));
    expect(state).toHaveBeenCalledTimes(2);
    expect(aiAccount).toHaveBeenNthCalledWith(3, { action: "status", agent: "claude", configDir: "A" });
    expect(aiAccount).toHaveBeenNthCalledWith(4, { action: "status", agent: "claude", configDir: "B" });
    replies[3]("b@example.org");
    replies[2]("a@example.org");
    await vi.waitFor(() => expect(labels[0].innerHTML).toContain("a@example.org"));
    replies[1]("old-b"); replies[0]("old-a");
    await background;
    expect(labels[0].innerHTML).toContain("a@example.org");
    expect(labels[1].innerHTML).toContain("b@example.org");
    state.mockRejectedValueOnce(new Error("private"));
    click(0);
    await vi.waitFor(() => expect(labels[0].innerHTML).toContain('data-state="failed"'));
    expect(labels[0].innerHTML).not.toContain("private");
    aiAccount.mockRejectedValueOnce(new Error("secret"));
    click(0);
    await vi.waitFor(() => expect(aiAccount).toHaveBeenCalledTimes(5));
    expect(labels[0].innerHTML).not.toContain("secret");
    click(0);
    await vi.waitFor(() => expect(replies).toHaveLength(5));
    replies[4]("retry@example.org");
    await vi.waitFor(() => expect(labels[0].innerHTML).toContain("retry@example.org"));
    expect(labels[1].innerHTML).toContain("b@example.org");
  } finally { vi.unstubAllGlobals(); }
});
