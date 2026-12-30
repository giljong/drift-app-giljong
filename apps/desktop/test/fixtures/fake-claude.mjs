/**
 * Stands in for Claude Code in tests of whole sessions: it reports through the same hooks, finds Drift's tools through
 * the same config file and takes messages from its terminal. It costs nothing and changes only the folder it is started in.
 * What it was given goes into `calls.log` beside $HOME, one JSON line each: the tests count these, not what a screen says.
 *
 * Words in the request: HOLD waits for the file `go` in $HOME before it reports, ALLOW asks for a permission first.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
if (args[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: true }));
  process.exit(0);
}
if (args.includes("--version")) {
  console.log("2.0.0 (Claude Code)");
  process.exit(0);
}
const valueOf = (flag) => args[args.indexOf(flag) + 1];
const settings = JSON.parse(readFileSync(valueOf("--settings"), "utf8"));
const mcp = Object.values(JSON.parse(readFileSync(valueOf("--mcp-config"), "utf8")).mcpServers)[0].url;
const session = args.includes("--resume") ? valueOf("--resume") : valueOf("--session-id");
const hookUrl = settings.hooks.Stop[0].hooks[0].url;
const HOME = process.env.HOME;
const note = (kind, text) => appendFileSync(path.join(HOME, "calls.log"), `${JSON.stringify({ kind, text, session, pid: process.pid, at: Date.now() })}\n`);

const post = async (url, body) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
  const text = await r.text();
  return text ? JSON.parse(text) : null;
};
const hook = (hook_event_name, more = {}) => post(hookUrl, { hook_event_name, session_id: session, cwd: process.cwd(), ...more }).catch(() => null);
let n = 0;
const rpc = async (method, params = {}) => (await post(mcp, { jsonrpc: "2.0", id: ++n, method, params }))?.result;
const tool = async (name, input) => {
  const r = await rpc("tools/call", { name, arguments: input });
  note("tool", `${name} ${JSON.stringify(r?.content?.[0]?.text ?? r)}`);
  return r;
};
const until = async (done) => { while (!done()) await new Promise((r) => setTimeout(r, 40)); };

async function turn(text) {
  note("prompt", text);
  await hook("UserPromptSubmit", { prompt: text });
  process.stdout.write(`\r\nworking on: ${text.split("\n")[0].slice(0, 60)}\r\n`);
  const names = (await rpc("tools/list")).tools.map((t) => t.name);
  if (names.includes("qa_report")) {
    await tool("qa_report", { verdict: "pass", summary: "확인함", cases: [{ name: "파일이 있다", result: "pass", evidence: "made.ts를 읽음", condition_ids: ["C1"] }] });
  } else {
    if (text.includes("ALLOW")) {
      const r = await hook("PermissionRequest", { tool_name: "Bash", tool_input: { command: "npm run migrate" } });
      note("answer", JSON.stringify(r));
    }
    if (text.includes("HOLD")) await until(() => existsSync(path.join(HOME, "go")));
    writeFileSync("made.ts", `export const made = ${Date.now()};\n`);
    await tool("task_report", { outcome: "done", summary: "made.ts를 만들었습니다.", changed_files: ["made.ts"], checks: [], unverified: [] });
  }
  await hook("Stop");
}

process.on("SIGHUP", () => process.exit(0));
note("start", args.includes("--resume") ? "resume" : "new");
await rpc("initialize", { protocolVersion: "2025-06-18" });
await hook("SessionStart", { source: "startup" });
let queue = Promise.resolve();
const at = args.indexOf("--");
if (at > 0) queue = queue.then(() => turn(args[at + 1]));

let line = "";
process.stdin.setRawMode?.(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  for (const ch of d.replace(/\x1b\[20[01]~/g, "")) {
    if (ch === "\x03") line = "";
    else if (ch === "\r") {
      const text = line.trim();
      line = "";
      if (text) queue = queue.then(() => turn(text));
    } else line += ch;
  }
});
