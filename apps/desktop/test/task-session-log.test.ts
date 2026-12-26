import { describe, expect, it } from "vitest";
import { claudeErrorKind, lastSteps, parseClaudeLimit, parseCodexTurnError } from "../electron/tasks/session-log";
import { maskSecrets } from "../src/shared/task-handoff";
import { accountUse, normalizeSettings, pickSuccessor } from "../src/shared/task-core";

const lines = (...rows: object[]) => rows.map((r) => JSON.stringify(r)).join("\n");
const ev = (payload: object) => ({ type: "event_msg", payload });

describe("Claude", () => {
  const row = { type: "assistant", isApiErrorMessage: true, error: "rate_limit", quotaLimits: { status: "rejected", resetsAt: 1_800_000_000 } };
  it("finds the reset time of a limit that is still the last word", () => {
    expect(parseClaudeLimit(lines({ type: "user" }, row, { type: "system" }))).toBe(1_800_000_000_000);
    expect(parseClaudeLimit(lines(row, { type: "assistant", message: {} }))).toBeUndefined();
    expect(parseClaudeLimit(lines({ ...row, quotaLimits: undefined }))).toBeUndefined();
  });
  it("sorts the hook's error names", () => {
    expect(["rate_limit", "billing_error", "server_error", "unknown"].map(claudeErrorKind)).toEqual(["limit", "account", "transient", "transient"]);
  });
  it("lists its last words and steps, without Drift's own tools", () => {
    const text = lines({
      type: "assistant",
      message: { content: [{ type: "text", text: "Adding the filter." }, { type: "tool_use", name: "Edit", input: { file_path: "src/a.ts" } }, { type: "tool_use", name: "mcp__drift_tasks__task_get", input: {} }] },
    });
    expect(lastSteps(text, false)).toBe("Adding the filter.\n[Edit] src/a.ts");
  });
});

describe("Codex", () => {
  const start = ev({ type: "task_started" });
  const use = (used: number, reached: string | null = null) =>
    ev({ type: "token_count", rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_at: 1_800_000_000 }, rate_limit_reached_type: reached } });
  it("knows a limit error, with the reset time of the full window", () => {
    const t = lines(start, use(100), ev({ type: "error", message: "You've hit your usage limit.", codex_error_info: "usage_limit_exceeded" }));
    expect(parseCodexTurnError(t)).toMatchObject({ kind: "limit", resetsAt: 1_800_000_000_000 });
    expect(parseCodexTurnError(lines(start, use(40), ev({ type: "error", message: "401 unauthorized" })))).toMatchObject({ kind: "account" });
    expect(parseCodexTurnError(lines(start, ev({ type: "error", message: "stream disconnected" })))).toMatchObject({ kind: "transient" });
  });
  it("is quiet about turns that ended well, recovered, or are older", () => {
    const done = ev({ type: "task_complete", last_agent_message: "Done" });
    expect(parseCodexTurnError(lines(start, use(100), done))).toBeNull();
    expect(parseCodexTurnError(lines(start, ev({ type: "error", message: "x" }), start, use(3), done))).toBeNull();
    expect(parseCodexTurnError(lines(start, ev({ type: "stream_error", message: "x" }), ev({ type: "agent_message" }), done))).toBeNull();
  });
});

describe("accounts", () => {
  it("reports only what is known", () => {
    expect(accountUse(undefined, 0)).toEqual({ state: "unknown" });
    expect(accountUse({ at: 0, windows: [{ name: "5h", usedPercent: 97, resetsAt: 50 }, { name: "7d", usedPercent: 10, resetsAt: 900 }] }, 10)).toEqual({ state: "low", left: 3, resetsAt: 50 });
    // The full window has passed: what is used now is not known from it.
    expect(accountUse({ at: 0, windows: [{ name: "5h", usedPercent: 100, resetsAt: 50 }] }, 60)).toEqual({ state: "unknown" });
  });
  it("profiles with the same login are not substitutes for each other", () => {
    const s = normalizeSettings({
      profiles: [{ id: "opus", label: "o", agent: "claude", model: "opus" }, { id: "b", label: "b", agent: "claude", configDir: "C:\\acc\\b" }, { id: "b2", label: "b2", agent: "claude", configDir: "c:/ACC/b/", model: "haiku" }],
      handoffTo: ["opus", "b2", "ghost"],
    });
    expect(s.handoffTo).toEqual(["opus", "b2"]);
    const pick = (from: { agent: "claude"; configDir?: string }) => pickSuccessor(s, from, {}, 0, () => true)?.id;
    expect(pick({ agent: "claude" })).toBe("b2");
    expect(pick({ agent: "claude", configDir: "C:/acc/b" })).toBe("opus");
  });
});

it("maskSecrets knows a secret from a number of tokens and from a sentence", () => {
  for (const s of ["기본값은 --max-tokens 128000", "--max-tokens=128000 max_tokens: 256000", "refresh-token endpoint", "access-token 만료시간을설정합니다.", "문구는 --token 옵션으로변경하세요.", 'tokenizer = "한국어 뉴스 전용"', '--tokenizer="Korean news model"', "token_count: 12345678", "--token 사용하세요.", "--token 필수입니다.", "the --token is set by --password or env", 'tokenizer_path = "models/korean"', 'token-limit = "nine thousand"', "옵션 --token 1개를 입력하세요.", "설정은 --token v2를 쓰세요.", "OpenAI 설정은 --token 필수입니다.", "기본값은 max_tokens=128000.", '{"max_tokens":128000,"top_p":1}', "TOKEN_ISSUER=internal-auth", "TOKEN_URL=https://auth.test/token", '{"at":"http://localhost:3000","to":"me@x.test"}', "http://localhost:3000?to=me@x.test", "http://localhost:3000,me@x.test", "token_issued_at=2026-12-01", "PWD=/Users/x/y", "PASSWORD_MIN_LENGTH=8", '{"minPasswordLength":8,"requireNumbers":true}', "password_min_length: 8", "tokens.map(token => token.text)로 바꿔 주세요.", "AWS_KEY_NAME=x", "우선 --token (필수) 항목입니다.", "문서에서는 token=v2 라고 설명한다.", "token: string;", "password: null", '{"note":"enter the password:","x":1}']) expect(maskSecrets(s)).toBe(s);
  for (const s of ['check --password "sample phrase 987" x', "check --password 'sample phrase 987' x", 'password="sample phrase 987"', '["--password","sample phrase 987"]', '{"command":"check --db-password \\"sample phrase 987\\""}', "--token SAMPLE_987", "--api-key SAMPLE_987", "--authToken SAMPLE_987", "--apiKey SAMPLE_987", 'check --password "sample 암호 987"', '["--password","sample 암호 987"]', "check --password sample암호987", "max_tokens=123456-sample", "PASSWORDLESS_SECRET=SAMPLE_987", "TOKENIZER_ACCESS_TOKEN=SAMPLE_987", "passwordless_api_key: SAMPLE_987", "demo --user 홍길동 --password sample암호987 자료.txt", "demo --password 987X!", "PASSWORD=987X!", "tokenizer=token=SAMPLE_987", "TOKENIZER_TOKENS=SAMPLE_987", `${"SERVICE_".repeat(12)}TOKEN=SAMPLE_987`, "TOKEN_ISSUER_SECRET=SAMPLE_987", "demo --password 987", "demo --password=987", 'demo --password="987!"', "demo --password phrase.987", 'password="sample 987 cut off', "demo --secret-key SAMPLE_987", "token_type=word,token=SAMPLE_987", "token_agent=SAMPLE_987", "CREDENTIALS_URL=https://a:SAMPLE_987@x.test/p", "SECRET_URL=https://hooks.test/SAMPLE_987", '{"secretUrl":"https://hooks.test/SAMPLE_987"}', "PASSWORD_URL=https://x.test/SAMPLE_987", "TOKEN_URL=https://a:SAMPLE_987@x.test/token", "git clone https://a:SAMPLE_987@x.test/r.git", "postgres://a:2026&SAMPLE_987@x.test/db", "PASSWORD_POLICY_TOKEN=SAMPLE_987", "passWord=SAMPLE_987", "'password' => 'SAMPLE_987'"]) {
    const out = maskSecrets(s);
    expect(out).toContain("[hidden]");
    expect(out).not.toMatch(/sample|phrase|987/i);
    expect(maskSecrets(out)).toBe(out);
  }
});
it("maskSecrets tells a Korean password in a command from the next word of a sentence", () => {
  for (const s of ["demo --password 가상검수암호!", "$ demo --user 홍길동 --password 가상검수암호", '{"command":"demo --password 가상검수암호"}', "cd x\n./demo --password 가상검수암호"]) expect(maskSecrets(s)).not.toContain("가상검수암호");
  expect(maskSecrets("demo --password hello!")).toBe("demo --password [hidden]");
  expect(maskSecrets("demo --password qx.t")).toBe("demo --password [hidden]");
});
it("maskSecrets hides keys but keeps ordinary words", () => {
  const s = maskSecrets('API_KEY=abcdef123456 "password": "hunter22" Bearer abcdefghijklmnop sk-ant-abcdefghijklmnopqrst the token count is 5');
  expect(s).not.toMatch(/abcdef|hunter22/);
  expect(s).toContain("the token count is 5");
});
