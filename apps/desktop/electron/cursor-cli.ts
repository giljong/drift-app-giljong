import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { stripVTControlCharacters } from "node:util";
import { mapAgentHookToStatus, type ClaudeAgentStatus } from "./claude-hooks";

function file(p: string): boolean {
  try { return statSync(p).isFile(); } catch { return false; }
}

/** 편집기 래퍼와 현재 폴더는 자동 탐색 대상에서 제외한다. */
export function cursorInstall(env: NodeJS.ProcessEnv, own: string | null, scripts: (root: string, denied: () => void) => string[], home = os.homedir(), exists = file) {
  const win = process.platform === "win32";
  const local = env.LOCALAPPDATA;
  const roots = [path.join(home, ".local", "bin"), ...(win ? [] : ["/opt/homebrew/bin", "/usr/local/bin"]),
    ...(env.PATH ?? env.Path ?? "").split(path.delimiter)].filter(p => path.isAbsolute(p));
  const find = (name: string) => roots.map(root => path.join(root, win ? name + ".exe" : name)).find(exists);
  const valid = (p: string) => path.isAbsolute(p) && exists(p) && !/^(cursor|grok-build)(\.exe)?$/i.test(path.basename(p)) &&
    (!win || /\.(exe|[cm]?js)$/i.test(p));
  if (own) {
    if (!valid(own)) return { error: "Cursor 에이전트 실행 파일을 지정하세요. 편집기와 배치 파일은 지원하지 않습니다." };
    if (/^grok(\.exe)?$/i.test(path.basename(own))) return { successor: own };
    return { cli: own };
  }
  let blocked = false;
  if (win && local && path.isAbsolute(local)) {
    const root = path.join(local, "cursor-agent");
    const cli = [path.join(root, "cursor-agent.exe"), path.join(root, "agent.exe"),
      ...scripts(path.join(root, "versions"), () => { blocked = true; }).flatMap(p => {
        const dir = path.dirname(p);
        return [path.join(dir, "cursor-agent.exe"), path.join(dir, "agent.exe"),
          ...(exists(path.join(dir, "node.exe")) ? [p] : [])];
      })].find(exists);
    if (cli) return { cli };
  }
  const cli = find("cursor-agent");
  if (cli) {
    try {
      const target = realpathSync(cli);
      if (/^grok(\.exe)?$/i.test(path.basename(target))) return { successor: target };
    } catch { /* 실행 여부는 버전 조회에서 확인한다. */ }
    return { cli };
  }
  // 일반적인 이름인 agent는 Cursor 설치로 연결된 링크만 신뢰한다.
  const alias = find("agent");
  if (alias) {
    try {
      const target = realpathSync(alias);
      if (/^cursor-agent(\.exe)?$/i.test(path.basename(target))) return { cli: target };
    } catch { /* 연결이 끊어진 링크 */ }
  }
  const successor = find("grok");
  if (successor) return { successor, blocked };
  if (blocked) return { blocked, error: "Cursor CLI 설치 폴더의 읽기 권한을 확인하세요." };
  return { error: "Cursor CLI를 찾지 못했습니다. 설치 위치와 실행 권한을 확인하세요." };
}

/** Inspect only the final terminal output. Never forward the prompt or stack trace. */
export function cursorCloseReason(tail: string): "cursor_sqlite_blocked" | "cursor_policy_blocked" | undefined {
  const text = stripVTControlCharacters(tail).replace(/\s+/g, "");
  if (!/Error:(?:An)?ApplicationControlpolicyhasblockedthisfile|(?:응용프로그램|애플리케이션|앱)제어정책.{0,40}차단/i.test(text)) return;
  if (/node_sqlite3\.node/i.test(text)) return "cursor_sqlite_blocked";
  if (/node-loader:|ERR_DLOPEN_FAILED|\.node\b/i.test(text)) return "cursor_policy_blocked";
}

export function cursorStatus(event: string, raw: unknown, previous?: ClaudeAgentStatus): ClaudeAgentStatus {
  if (event === "sessionEnd") return previous === "done" || previous === "error" ? previous : "idle";
  if (event !== "stop") return mapAgentHookToStatus(event);
  const status = (raw as { status?: unknown } | null)?.status;
  return status === "completed" ? "done" : "error";
}

export function cursorFlags(help: string, args: string[]): string[] {
  const flags = new Set(help.match(/--[\w-]+/g));
  return args.filter(a => a.startsWith("--") && !flags.has(a));
}

/** 정책 응답을 기다린다. 거절 또는 연결 실패 시 도구 실행을 차단한다. */
export const CURSOR_POLICY_RELAY = `
const http = require("node:http");
const { DRIFT_HOOK_PORT: port, DRIFT_CARD_ID: card, DRIFT_RUN_ID: run } = process.env;
if (!port || !card) process.exit(2);
setTimeout(() => process.exit(2), 4000).unref();
let body = "";
process.stdin.setEncoding("utf8").on("data", c => body += c).on("end", () => {
  const hook = JSON.parse(body);
  if (hook.hook_event_name !== "preToolUse" || !hook.tool_name || !hook.tool_input ||
      typeof hook.tool_input !== "object" || Array.isArray(hook.tool_input)) process.exit(2);
  const req = http.request({
    host: "127.0.0.1", port, method: "POST",
    path: "/hook/" + encodeURIComponent(card) + (run ? "?run=" + encodeURIComponent(run) : ""),
    headers: { "Content-Type": "application/json" }
  }, res => {
    let reply = "";
    res.setEncoding("utf8").on("data", c => reply += c).on("end", () => {
      try {
        if (res.statusCode === 200 && JSON.parse(reply).cursorChecked === true) {
          console.log(JSON.stringify({permission:"allow"}));
          return;
        }
      } catch {}
      process.exit(2);
    });
  });
  req.on("error", () => process.exit(2));
  req.end(body);
});
process.on("uncaughtException", () => process.exit(2));
`;
