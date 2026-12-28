import { fileURLToPath } from "node:url";
import { managedOpenCode } from "../electron/tasks/provider-runtime";
import { afterEach, describe, expect, it } from "vitest";
import { createAcpBackend, probeAcp, type AcpEvents, type AcpLaunch, type AcpPermission, type AcpTool } from "../electron/tasks/acp";

const fixture = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));
const command = (scenario: string) => ({
  file: process.execPath, args: [fixture, scenario], spawnCwd: process.cwd(), env: { PATH: process.env.PATH ?? "" },
});
const active = new Set<ReturnType<typeof createAcpBackend>>();
afterEach(async () => {
  await Promise.all([...active].map((backend) => backend.dispose()));
  active.clear();
});

function run(prompt = "", scenario = "", extra: Partial<AcpLaunch> = {}, answer: AcpEvents["onPermission"] = async () => null) {
  const states: string[] = [];
  const sessions: string[] = [];
  const tools: AcpTool[] = [];
  const texts: string[] = [];
  const plans: Parameters<AcpEvents["onPlan"]>[0][] = [];
  const permissions: AcpPermission[] = [];
  const usage: Parameters<AcpEvents["onUsage"]>[0][] = [];
  const errors: Parameters<AcpEvents["onError"]>[0][] = [];
  const exits: number[] = [];
  let output = "";
  const backend = createAcpBackend({
    ...command(scenario), label: "테스트", locale: "ko", sessionCwd: "/work", prompt, ...extra,
  }, {
    onState: (s) => states.push(s),
    onSession: (s) => sessions.push(s),
    onTool: (tool) => tools.push(tool),
    onText: (text) => texts.push(text),
    onPlan: (entries) => plans.push(entries),
    onPermission(p) { permissions.push(p); return answer(p); },
    onUsage: (u) => usage.push(u),
    onError: (e) => errors.push(e),
  });
  active.add(backend);
  backend.onData((chunk) => { output += chunk; });
  backend.onExit(({ exitCode }) => exits.push(exitCode));
  const wait = (done: () => boolean) => expect.poll(() => done() || errors, { timeout: 4000, interval: 10 }).toBe(true);
  const idle = (count = 1) => wait(() => states.filter((s) => s === "idle").length >= count);
  return {
    backend, states, sessions, tools, texts, plans, permissions, usage, errors, exits,
    output: () => output, write: backend.write, wait, idle,
  };
}

describe("ACP 세션", () => {
  it("우리가 누르는 Enter는 넣어 둔 줄에만 쓰이고, 답하던 권한 번호를 확정하지 않는다", async () => {
    let done: (v: null) => void = () => undefined;
    const r = run("승인", "many", {}, () => new Promise((ok) => { done = ok; }));
    await r.wait(() => r.permissions.length === 1);
    r.write("\x1b[200~둘째\x1b[201~");
    r.backend.name(["b"]);
    r.write("1");
    r.backend.enter();
    expect([r.backend.typing(), r.backend.unsent()]).toEqual([false, ["b"]]);
    r.backend.enter();
    expect(r.states).toEqual(["working", "attention"]);
    done(null);
  });

  it("줄에 넣은 메시지 번호는 누가 Enter를 눌러도 그 줄과 함께 가고, 지운 줄에서는 사라진다", async () => {
    const r = run("첫 일", "", { ids: ["a"] });
    expect(r.backend.unsent()).toEqual(["a"]);
    r.write("\x1b[200~둘째\x1b[201~");
    r.backend.name(["b"]);
    expect(r.backend.unsent()).toEqual(["a", "b"]);
    r.write("\r");
    r.write("\r");
    r.write("내가 쓴 말\r");
    expect(r.backend.unsent()).toEqual(["a", "b"]);
    await r.idle(3);
    expect(r.backend.unsent()).toEqual([]);
    r.write("\x1b[200~셋째\x1b[201~");
    r.backend.name(["c"]);
    r.write("\x03");
    expect(r.backend.unsent()).toEqual([]);
    // 쉬는 중에는 Enter를 누르는 순간 전달된다.
    r.write("넷째");
    r.backend.name(["d"]);
    const at = r.states.length;
    r.write("\r");
    expect([r.states.slice(at), r.backend.unsent()]).toEqual([["working"], []]);
    await r.idle(4);
    expect(r.texts).toEqual(["첫 일", "둘째", "내가 쓴 말", "넷째"]);
  });

  it("새 세션에 작업 폴더와 HTTP 도구를 전달하고 첫 메시지를 먼저 보낸다", async () => {
    const mcp = { name: "drift", url: "http://localhost:1234/mcp" };
    const r = run("요청 기록", "", { mcp });
    r.write("두 번째\r");
    await r.idle(2);
    expect(r.backend.target).toEqual({ kind: "local", cwd: "/work" });
    expect(await r.backend.getCwd()).toBe("/work");
    await expect(r.backend.exec("ls")).rejects.toThrow("exec");
    expect(r.sessions).toEqual(["새 세션"]);
    expect(JSON.parse(r.texts[0])).toEqual([
      { method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } },
      { method: "session/new", params: { cwd: "/work", mcpServers: [{ type: "http", ...mcp, headers: [] }] } },
      { method: "session/prompt", params: { sessionId: "새 세션", prompt: [{ type: "text", text: "요청 기록" }] } },
    ]);
    expect(r.texts[1]).toBe("두 번째");
    expect(r.states).toEqual(["working", "idle", "working", "idle"]);
    expect(r.errors).toEqual([]);
  });

  it.each([
    ["resume", "session/resume"], ["load", "session/load"], ["none", "session/new"],
  ])("세션 복원 기능에 맞게 %s 경로를 고르고 지난 대화를 재전송하지 않는다", async (scenario, method) => {
    const r = run("요청 기록", scenario, { sessionId: "저장됨" });
    await r.idle();
    const resumed = scenario !== "none";
    expect(r.sessions).toEqual([resumed ? "저장됨" : "새 세션"]);
    expect(r.texts).toHaveLength(1);
    expect(JSON.parse(r.texts[0])[1]).toEqual({
      method, params: { cwd: "/work", mcpServers: [], ...(resumed ? { sessionId: "저장됨" } : {}) },
    });
    expect(r.tools).toEqual([]);
    expect(r.plans).toEqual([]);
    expect(r.output()).not.toContain("이전");
    if (scenario === "load") expect(r.usage).toEqual([{ usedTokens: 42, contextTokens: 100 }]);
    if (!resumed) expect(r.output()).toContain("새 세션을 엽니다");
  });

  it.each([
    ["model", "session/set_config_option", { configId: "engine", value: "m2" }],
    ["legacy", "session/set_model", { modelId: "m2" }],
  ])("첫 메시지 전에 %s 형식의 모델을 선택한다", async (scenario, method, change) => {
    const r = run("요청 기록", scenario, { model: "m2" });
    await r.idle();
    expect(JSON.parse(r.texts[0])[2]).toEqual({ method, params: { sessionId: "새 세션", ...change } });
  });

  it.each(["deepseek-chat", "qwen/qwen3", "llama3:latest"])("구독 CLI 없이 모의 ACP에서 %s 업무를 시작한다", async model => {
    const managed = managedOpenCode({ api: "chat", label: "테스트", id: "demo", auth: "none", baseUrl: "http://localhost:11434/v1", model },
      undefined, "한글 검증 계정", "http://127.0.0.1:1234/ai/mock");
    const r = run("요청 기록", "managed", { ...managed, strictModel: true, mcp: { name: "drift", url: "http://localhost/mcp" } });
    await r.idle();
    expect(r.errors).toEqual([]);
    expect(JSON.parse(r.texts[0])[2].method).toBe("session/prompt");
  });

  it("관리 계정의 모델이 없으면 다른 모델로 지시를 보내지 않는다", async () => {
    const r = run("요청 기록", "model", { model: "없는 모델", strictModel: true });
    await r.wait(() => r.exits.length === 1);
    expect(r.errors[0]?.text).toContain("선택한 계정");
    expect(r.texts).toEqual([]);
  });

  it("지정한 모델이 없으면 알리고 현재 모델로 진행한다", async () => {
    const r = run("요청 기록", "model", { model: "없는 모델" });
    await r.idle();
    expect(r.output()).toContain("없는 모델");
    expect(JSON.parse(r.texts[0])[2].method).toBe("session/prompt");
  });

  it("HTTP 도구를 요구하는 경우에만 미지원 에이전트를 중단한다", async () => {
    const blocked = run("시작", "no-http", { mcp: { name: "drift", url: "http://localhost/mcp" } });
    await blocked.wait(() => blocked.exits.length === 1);
    expect(blocked.errors).toEqual([{ kind: "other", text: expect.stringContaining("Drift의 업무 도구") }]);
    expect(blocked.states).toEqual(["idle"]);
    expect(blocked.sessions).toEqual([]);
    const allowed = run("계속", "no-http");
    await allowed.idle();
    expect(allowed.texts).toEqual(["계속"]);
  });

  it("파일, 터미널, 미지의 요청에 메서드 없음으로 응답한다", async () => {
    const r = run("지원 범위");
    await r.idle();
    expect(r.texts).toEqual(["fs/read_text_file,fs/write_text_file,terminal/create,unknown"]);
  });
});

describe("대화와 카드 입력", () => {
  it("메시지별로 묶고 도구의 부분 변경, 계획, 사용량을 반영한다", async () => {
    const r = run("시작");
    await r.idle();
    expect(r.texts).toEqual(["첫 답변", "두 번째", "마지막"]);
    expect(r.tools.map((t) => t.status)).toEqual(["pending", "in_progress", "completed"]);
    expect(r.tools.at(-1)).toEqual({
      id: "call", kind: "read", status: "completed", title: "설정 읽기",
      paths: ["/work/설정.txt"], input: { path: "/work/설정.txt" }, output: "내용",
    });
    expect(r.plans).toEqual([[{ text: "파일 읽기", status: "in_progress" }]]);
    expect(r.usage).toEqual([{ usedTokens: 21, contextTokens: 1024, costUsd: 0.01 }]);
    for (const s of ["설정 읽기", "/work/설정.txt", "completed", "파일 읽기", "두 번째"]) expect(r.output()).toContain(s);
    expect(r.output()).not.toContain("숨김");
    expect(r.errors).toEqual([]);
  });

  it("큰 줄과 나뉜 한글, 잘못된 JSON, 알 수 없는 갱신 이후에도 읽는다", async () => {
    const r = run("여러 줄");
    await r.idle();
    expect(r.texts).toEqual(["가".repeat(100_000) + "끝한글🙂"]);
    expect(r.errors).toEqual([]);
  });

  it("화면에 외부 제어 문자와 이스케이프를 내보내지 않는다", async () => {
    const r = run("제어 문자", "", { label: "\x1b[31m테스트\x1b[6n" });
    await r.idle();
    expect(r.texts).toEqual(["안녕!"]);
    expect(r.tools[0]).toMatchObject({ title: "검사", paths: ["위치"] });
    expect(r.output()).not.toMatch(/가짜|제목|2J|\x1b\[6n|\x1b\[31m|\x1b\[5m|[\x00\x07\x9b]/);
  });

  it("연결만 하면 대기하고 나뉜 붙여넣기와 한글, 지우기, 줄바꿈을 처리한다", async () => {
    const r = run();
    await r.idle();
    expect(r.states).toEqual(["idle"]);
    r.backend.resize(10, 2);
    r.write("문🙂\x7f장\x1b[20");
    r.write("0~첫째\r\n둘째\x1b[20");
    r.write("1~끝\b\r");
    r.write("가나다라마바\r");
    await r.idle(3);
    expect(r.texts).toEqual(["문장첫째\n둘째", "가나다라마바"]);
    expect(r.output()).toContain("가나다라마\r\n바");
  });

  it.each(["\x03", "\x1b"])("진행 중에 취소 키를 누르면 취소 응답 뒤에 대기열을 비운다 (%#)", async (key) => {
    const r = run("대기");
    await r.wait(() => r.tools.length === 1);
    r.write("둘\r셋\r");
    r.write(key);
    await r.idle(3);
    expect(r.texts).toEqual(["취소 수신", "둘", "셋"]);
    expect(r.states).toEqual(["working", "idle", "working", "idle", "working", "idle"]);
  });
});

describe("승인 요청", () => {
  it("앱의 선택을 보내고 작업 상태로 돌아간다", async () => {
    const r = run("승인", "", {}, async () => ({ optionId: "yes" }));
    await r.idle();
    expect(r.permissions[0].tool).toMatchObject({ title: "설정 읽기", kind: "read", paths: ["/work/설정.txt"] });
    expect(r.permissions[0].options.map((o) => o.id)).toEqual(["yes", "no"]);
    expect(r.texts).toEqual(["yes"]);
    expect(r.states).toEqual(["working", "attention", "working", "idle"]);
    expect(r.output()).toContain("1. 한 번 허용");
    expect(r.output()).toContain("2. 거절");
  });

  it.each([["1", "yes"], ["2", "no"], ["\x1b", "no"], ["\x03", "취소 수신 cancelled"]])(
    "앱이 보류하면 키로 선택하거나 취소한다 (%#)", async (key, reply) => {
      const r = run("승인");
      await r.wait(() => r.permissions.length === 1);
      r.write(key);
      await r.idle();
      expect(r.texts).toEqual([reply]);
    }
  );

  it("붙여넣은 번호는 다음 메시지로 남기고 승인으로 쓰지 않는다", async () => {
    const r = run("승인");
    await r.wait(() => r.permissions.length === 1);
    r.write("\x1b[200~1\x1b[201~\r");
    r.write("2");
    await r.idle(2);
    expect(r.texts).toEqual(["no", "1"]);
  });

  it("두 자리 선택지는 첫 숫자만으로 승인하지 않는다", async () => {
    const r = run("승인", "many");
    await r.wait(() => r.permissions.length === 1);
    r.write("1");
    r.write("0");
    r.write("\r");
    await r.idle();
    expect(r.texts).toEqual(["10"]);
  });

  it("두 곳에서 동시에 답해도 먼저 도착한 답 하나만 전송한다", async () => {
    let decide!: (choice: { optionId: string }) => void;
    const r = run("승인", "", {}, () => new Promise((resolve) => { decide = resolve; }));
    await r.wait(() => r.permissions.length === 1);
    r.write("2");
    decide({ optionId: "yes" });
    await r.idle();
    r.write("응답 수\r");
    await r.idle(2);
    expect(r.texts).toEqual(["no", "1"]);
    expect(r.states).toEqual(["working", "attention", "working", "idle", "working", "idle"]);
  });

  it("앱의 취소와 에이전트의 승인 요청 철회에 취소로 응답한다", async () => {
    const r = run("승인", "", {}, async () => ({ cancelled: true }));
    await r.idle();
    expect(r.texts).toEqual(["cancelled"]);
    const withdrawn = run("승인 철회");
    await withdrawn.idle();
    expect(withdrawn.texts).toEqual(["cancelled"]);
  });

  it("같은 요청 번호가 다시 쓰여도 지난 승인의 늦은 답을 무시한다", async () => {
    const answers: Array<(choice: { optionId: string }) => void> = [];
    const r = run("승인", "", {}, () => new Promise((resolve) => { answers.push(resolve); }));
    await r.wait(() => answers.length === 1);
    r.write("승인\r");
    r.write("2");
    await r.wait(() => answers.length === 2);
    answers[0]({ optionId: "yes" });
    answers[1]({ optionId: "no" });
    await r.idle(2);
    expect(r.texts).toEqual(["no", "no"]);
  });

  it("승인을 기다릴 때 Ctrl+C는 질문이 아니라 차례를 끝낸다", async () => {
    const r = run("승인", "", {}, () => new Promise(() => undefined));
    await r.wait(() => r.permissions.length === 1);
    r.write("\x03");
    await r.idle();
    expect(r.texts).toEqual(["취소 수신 cancelled"]);
  });

  it("초기화 중에 멈추면 다음 지시가 올 때까지 시작하지 않고, 처음 지시도 잃지 않는다", async () => {
    const r = run("처음 지시");
    r.write("\x1b");
    await r.idle();
    await new Promise((done) => setTimeout(done, 100));
    expect(r.texts).toEqual([]);
    expect(r.states).toEqual(["idle"]);
    r.write("계속\r");
    await r.idle(2);
    expect(r.texts.join(" ")).toMatch(/처음 지시[\s\S]*계속/);
  });

  it("이어받지 못하면 새 세션에 전체 지시를 보낸다", async () => {
    const r = run("이어서", "", { sessionId: "옛 세션", freshPrompt: "시작" });
    await r.idle();
    expect(r.texts.join(" ")).toContain("첫");
  });

  it("읽기 전용이면 쓰기 승인을 제공하지 않고 잘못된 답도 허용하지 않는다", async () => {
    const r = run("쓰기", "", { readOnly: true }, async () => ({ optionId: "yes" }));
    await r.idle();
    expect(r.permissions[0].options.map((o) => o.kind)).toEqual(["reject_once"]);
    expect(r.texts).toEqual(["cancelled"]);
  });
});

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

describe("오류, 종료와 실행 점검", () => {
  it("세션 생성 시 인증 필요 오류를 한 번만 알린다", async () => {
    const r = run("시작", "auth");
    await r.wait(() => r.exits.length === 1);
    expect(r.errors).toEqual([{ kind: "auth", text: "로그인 필요" }]);
    expect(r.output()).toContain("로그인 필요");
    expect(r.texts).toEqual([]);
  });

  it("요청 오류를 분류하고 다음 메시지를 처리한다", async () => {
    const r = run("한도");
    r.write("할당량\r요청 제한\r사용 제한\r통신 오류\r서버 오류\r기타 오류\r복구\r");
    await r.idle(8);
    expect(r.errors.map((e) => e.kind)).toEqual(["limit", "limit", "limit", "limit", "transient", "transient", "other"]);
    expect(r.texts).toEqual(["복구"]);
  });

  it("응답이 중단된 원인을 화면에 남긴다", async () => {
    const r = run("refusal");
    r.write("max_tokens\rmax_turn_requests\r");
    await r.idle(3);
    for (const reason of ["refusal", "max_tokens", "max_turn_requests"]) expect(r.output()).toContain(`응답 중단 (${reason})`);
  });

  it("갑자기 종료되면 표준 오류의 끝부분과 종료 코드를 알린다", async () => {
    const r = run("강제 종료");
    await r.wait(() => r.exits.length > 0);
    expect(r.exits).toEqual([17]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].text).toContain("마지막 오류");
    expect(r.output()).not.toMatch(/버려질 내용|\x1b\[2J/);
    expect(r.states.at(-1)).toBe("idle");
  });

  it("실행 파일이 없으면 오류와 종료를 한 번씩 알린다", async () => {
    const r = run("시작", "", { file: fixture + ".missing" });
    await r.wait(() => r.exits.length > 0);
    expect(r.exits).toHaveLength(1);
    expect(r.errors).toEqual([{ kind: "other", text: expect.stringContaining("ENOENT") }]);
    expect(r.sessions).toEqual([]);
  });

  it("여러 번 닫아도 종료 신호를 무시하는 손자까지 종료한다", async () => {
    const r = run("손자", "tree");
    await r.wait(() => r.tools.length > 0);
    const pid = (r.tools[0].input as { pid: number }).pid;
    expect(alive(pid)).toBe(true);
    await Promise.all([r.backend.dispose(), r.backend.dispose()]);
    await r.wait(() => !alive(pid) && !alive(r.backend.pid));
    expect(r.errors).toEqual([]);
  }, 10_000);

  it("초기화만 수행해 에이전트 정보와 기능을 확인한다", async () => {
    expect(await probeAcp(command("probe"))).toEqual({
      ok: true, name: "가짜", version: "1.2", resume: true, load: true, httpMcp: true, authMethods: ["sign-in"],
    });
    expect(await probeAcp(command("no-http"))).toMatchObject({ ok: true, resume: false, load: false, httpMcp: false });
  });

  it("버전 불일치, 무응답, 실행 실패를 점검 결과로 반환한다", async () => {
    expect(await probeAcp(command("version"))).toMatchObject({ ok: false, error: expect.stringContaining("v1") });
    expect(await probeAcp(command("timeout"), 100)).toMatchObject({ ok: false, error: expect.stringContaining("timeout") });
    expect(await probeAcp({ ...command(""), file: fixture + ".missing" })).toMatchObject({ ok: false, error: expect.stringContaining("ENOENT") });
  });
});

describe("세 번째 검수에서 나온 것", () => {
  it("시작하기 전에 멈춘 업무의 첫 요청을 보내지 않는다", async () => {
    let on = false;
    const r = run("요청 기록", "", { wanted: () => on });
    await r.idle();
    expect(r.texts).toEqual([]);
    on = true;
    r.write("다시\r");
    await r.wait(() => r.texts.length > 0);
    expect(r.errors).toEqual([]);
  });
  it("끝난 도구를 늦은 소식으로 다시 진행 중이라 하지 않는다", async () => {
    const r = run("늦은 소식");
    await r.idle();
    expect(r.tools.at(-1)!.status).toBe("completed");
  });
  it("편집이 건드리는 파일을 모두 센다", async () => {
    const r = run("여러 파일");
    await r.idle();
    expect(r.tools[0]!.paths).toEqual(["/work/a", "/etc/b", "../c"]);
  });
  it("링크를 지나갈 수 있는 경로는 같은 파일로 합치지 않는다", async () => {
    const r = run("경로 순서");
    await r.idle();
    expect(r.tools[0]!.paths).toEqual(["inside", "sub/../inside", "b", "../c"]);
  });
  it("취소에 답하지 않는 에이전트를 끝낸다", async () => {
    const r = run("무응답", "", { cancelMs: 100 });
    await r.wait(() => r.tools.length > 0);
    r.write("\x03");
    await r.wait(() => r.exits.length === 1);
    expect(r.states.at(-1)).toBe("idle");
  });
});
