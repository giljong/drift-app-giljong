import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const scenario = process.argv[2];
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const encode = (body) => JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n";
const send = (body) => process.stdout.write(encode(body));
const result = (id, value) => send({ id, result: value });
function error(id, code, message, data) {
  if (id === promptId) promptId = undefined;
  send({ id, error: { code, message, data } });
}
const history = [];
let sessionId;
let promptId;
let permissionCount = 0;
let cancelled = false;
let waiting = false;

const event = (update) => ({ method: "session/update", params: { sessionId, update } });
const chunk = (text, messageId) => event({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } });
const say = (text, id) => send(chunk(text, id));
const tool = {
  sessionUpdate: "tool_call", toolCallId: "call", title: "설정 읽기", kind: "read",
  locations: [{ path: "/work/설정.txt" }], rawInput: { path: "/work/설정.txt" },
};
const options = [
  { optionId: "yes", name: "한 번 허용", kind: "allow_once" },
  { optionId: "no", name: "거절", kind: "reject_once" },
];
if (scenario === "many") {
  for (let i = 3; i <= 10; i++) options.push({ optionId: String(i), name: `거절 ${i}`, kind: "reject_once" });
}

function finish(stopReason = "end_turn") {
  result(promptId, { stopReason });
  promptId = undefined;
}

function initialize(id, params) {
  assert.equal(params.protocolVersion, 1);
  assert.deepEqual(params.clientCapabilities, {});
  if (scenario === "timeout") return;
  result(id, {
    protocolVersion: scenario === "version" ? 2 : 1,
    agentInfo: { name: "가짜", version: "1.2" },
    agentCapabilities: {
      loadSession: ["load", "resume", "probe"].includes(scenario),
      sessionCapabilities: { resume: ["resume", "probe"].includes(scenario) ? {} : null },
      mcpCapabilities: { http: scenario !== "no-http" },
    },
    authMethods: [{ id: "sign-in", name: "로그인" }],
  });
}

function session(id, method, params) {
  assert.notEqual(scenario, "probe");
  if (scenario === "auth") return error(id, -32000, "로그인 필요");
  sessionId = params.sessionId ?? "새 세션";
  if (method === "session/load") {
    say("이전 기록");
    send(event({ ...tool, title: "이전 도구" }));
    send(event({ sessionUpdate: "plan", entries: [{ content: "이전 계획", status: "completed" }] }));
    // A live notification may already be in the same pipe read as the load response.
    const usage = event({ sessionUpdate: "usage_update", used: 42, size: 100, cost: { amount: 7, currency: "credits" } });
    process.stdout.write(encode({ id, result: {} }) + encode(usage));
    return;
  }
  const config = {};
  if (scenario === "managed") {
    const data = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
    assert.deepEqual(data.enabled_providers, ["drift"]);
    assert.equal(data.provider.drift.options.apiKey, "local-relay");
    assert.ok(data.provider.drift.models[data.model.slice(6)]);
    assert.equal(process.env.OPENAI_API_KEY, undefined);
    assert.ok(process.env.XDG_DATA_HOME.includes("검증 계정"));
    config.models = { currentModelId: data.model, availableModels: [{ name: "연결 모델", modelId: data.model }] };
  }
  if (scenario === "model") {
    config.configOptions = [
      { category: "mode", id: "mode", type: "select", options: [{ value: "m2" }] },
      { category: "model", id: "engine", type: "select", currentValue: "m1",
        options: [{ group: "g", name: "그룹", options: [{ name: "새 모델", value: "m2" }] }] },
    ];
  }
  if (scenario === "legacy") {
    config.models = { currentModelId: "m1", availableModels: [{ name: "새 모델", modelId: "m2" }] };
  }
  if (method === "session/new") config.sessionId = sessionId;
  result(id, config);
}

function prompt(id, params) {
  assert.equal(promptId, undefined, "앞 차례가 끝나기 전에 다음 요청이 도착함");
  assert.equal(params.sessionId, sessionId);
  assert.equal(params.prompt.length, 1);
  assert.equal(params.prompt[0].type, "text");
  promptId = id;
  cancelled = false;
  const text = params.prompt[0].text;
  switch (text) {
    case "요청 기록":
      say(JSON.stringify(history));
      break;
    case "시작":
      say("첫 ", "a");
      send(event({ sessionUpdate: "usage_update", used: 21, size: 1024, cost: { amount: 0.01, currency: "USD" } }));
      say("답변", "a");
      say("두 번째", "b");
      send(event({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "숨김" } }));
      send(event({ sessionUpdate: "plan", entries: [{ content: "파일 읽기", status: "in_progress" }] }));
      send(event(tool));
      send(event({ sessionUpdate: "tool_call_update", toolCallId: "call", status: "in_progress" }));
      send(event({ sessionUpdate: "tool_call_update", toolCallId: "call", status: "completed",
        content: [{ type: "content", content: { type: "text", text: "내용" } }] }));
      say("마지");
      say("막");
      break;
    case "승인":
    case "쓰기":
    case "명령":
    case "승인 철회":
      waiting = true;
      send(event({ ...tool, kind: text === "쓰기" ? "edit" : text === "명령" ? "execute" : "read" }));
      send({ id: "permission", method: "session/request_permission", params: { sessionId, toolCall: { toolCallId: "call" }, options } });
      if (text === "승인 철회") send({ method: "$/cancel_request", params: { requestId: "permission" } });
      return;
    case "응답 수":
      say(String(permissionCount));
      break;
    case "늦은 소식":
      send(event({ ...tool, toolCallId: "late" }));
      send(event({ sessionUpdate: "tool_call_update", toolCallId: "late", status: "completed" }));
      send(event({ sessionUpdate: "tool_call_update", toolCallId: "late", status: "in_progress" }));
      say("끝");
      break;
    case "여러 파일":
      send(event({ ...tool, kind: "edit", locations: [{ path: "/work/a" }], rawInput: { filePath: "/work/a", files: [{ path: "/etc/b" }], patchText: "*** Begin Patch\n*** Move to: ../c\n*** End Patch" } }));
      break;
    case "경로 순서":
      send(event({ ...tool, kind: "edit", locations: [{ path: "inside" }, { path: "sub/../inside" }], rawInput: { paths: ["b", "../c"] } }));
      break;
    case "무응답":
      deaf = true;
      send(event(tool));
      return;
    case "대기":
      send(event(tool));
      return;
    case "지원 범위":
      for (const method of ["fs/read_text_file", "fs/write_text_file", "terminal/create", "unknown"]) {
        send({ id: method, method, params: { sessionId } });
      }
      return;
    case "여러 줄": {
      const bytes = Buffer.from(encode(chunk("가".repeat(100_000) + "끝")));
      // Split a UTF-8 code point as well as the JSON line.
      const at = bytes.indexOf("끝") + 1;
      process.stdout.write(bytes.subarray(0, at), () => {
        process.stdout.write(bytes.subarray(at));
        process.stdout.write('깨진 JSON\nnull\n' + encode(event({ sessionUpdate: "unknown" })) + encode(chunk("한글")) + encode(chunk("🙂")));
        finish();
      });
      return;
    }
    case "제어 문자":
      say("안\x1b[");
      say("2J녕\x07\x1b]52;c;");
      say("가짜\x07!\x9b31m\x00");
      send(event({ ...tool, title: "\x1b]0;제목\x1b\\검사", locations: [{ path: "\x1b[5m위치" }] }));
      break;
    case "강제 종료":
      process.stderr.write("버려질 내용" + ".".repeat(8192) + "\x1b[2J마지막 오류\n", () => process.exit(17));
      return;
    case "손자": {
      const grandchild = spawn(process.execPath, ["-e", `
        process.on("SIGTERM", () => {});
        setTimeout(() => process.exit(1), 20000);
        console.log(process.pid);
      `], { stdio: ["ignore", "pipe", "ignore"] });
      // The PID is reported only after the signal handler is installed.
      grandchild.stdout.once("data", (data) => send(event({ ...tool, rawInput: { pid: Number(data) } })));
      return;
    }
    case "한도": return error(id, 429, "요청이 너무 많습니다");
    case "할당량": return error(id, -32603, "quota exceeded");
    case "요청 제한": return error(id, -32603, "rate_limit");
    case "사용 제한": return error(id, -32603, "usage limit");
    case "통신 오류": return error(id, -32603, "ECONNRESET");
    case "서버 오류": return error(id, -32603, "서비스 오류", { status: 503 });
    case "기타 오류": return error(id, -32603, "알 수 없는 오류");
    case "refusal":
    case "max_tokens":
    case "max_turn_requests":
      return finish(text);
    default: say(text);
  }
  finish();
}

const unsupported = [];
let deaf = false;
input.on("line", (line) => {
  const { jsonrpc, id, method, params, result: response, error: failure } = JSON.parse(line);
  assert.equal(jsonrpc, "2.0");
  if (method) history.push({ method, params });
  if (method === "initialize") return initialize(id, params);
  if (["session/new", "session/load", "session/resume"].includes(method)) return session(id, method, params);
  if (method === "session/set_config_option" || method === "session/set_model") return result(id, {});
  if (method === "session/prompt") return prompt(id, params);
  if (method === "session/cancel") {
    assert.equal(id, undefined);
    assert.equal(params.sessionId, sessionId);
    cancelled = true;
    if (deaf) return;
    if (scenario === "tree" || waiting) return;
    say("취소 수신");
    return finish("cancelled");
  }
  if (id === "permission") {
    permissionCount++;
    waiting = false;
    const outcome = response.outcome;
    say((cancelled ? "취소 수신 " : "") + (outcome.outcome === "selected" ? outcome.optionId : outcome.outcome));
    return finish(cancelled ? "cancelled" : "end_turn");
  }
  assert.equal(failure.code, -32601);
  unsupported.push(id);
  if (unsupported.length === 4) {
    say(unsupported.join(","));
    finish();
  }
});

if (scenario === "tree" && process.platform !== "win32") {
  // Leave the SIGTERM-resistant grandchild behind when the leader exits on EOF.
  input.once("close", () => process.exit(cancelled ? 0 : 1));
}
