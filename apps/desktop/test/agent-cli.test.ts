import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DRIFT_HOOK_MARKER,
  GEMINI_HOOK_EVENTS,
  agentHookCommand,
  cursorPluginFiles,
  cursorScripts,
  buildAgentCommand,
  codexApprovalHook,
  quoteForShell,
  resolveWindowsCli,
  shellCall,
  windowsRelayWrapper,
  hasCodexSession,
  hookSessionId,
  mergeGeminiHooks,
  resumableSessionId,
} from "../electron/agent-cli";
import { isStrayHookAfterStop, mapAgentHookToStatus, mapHookToStatus } from "../electron/claude-hooks";

const SID = "01a2a0cb-f88f-7361-8c7d-46479b226c1d";
const HOOK = agentHookCommand("/Apps/Drift", "/data/drift-agent-hook.cjs", "darwin");

describe("cursor", () => {
  it("takes the newest installed version and its own node", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-cursor-"));
    for (const v of ["2026.08.11-e8db854", "2026.8.9-aaa", "2026.10.02-bbb", "tmp"]) mkdirSync(path.join(dir, v));
    expect(cursorScripts(dir).map((p) => path.basename(path.dirname(p)))).toEqual(["2026.10.02-bbb", "2026.08.11-e8db854", "2026.8.9-aaa"]);
    expect(cursorScripts(path.join(dir, "none"))).toEqual([]);
    const script = cursorScripts(dir)[0]!;
    writeFileSync(path.join(path.dirname(script), "node.exe"), "");
    const cmd = buildAgentCommand({ agent: "cursor", cliPath: script, hookCommand: "h", platform: "win32", extraArgs: ["--plugin-dir", "C:\\d d"], initialPrompt: "do it" });
    expect(cmd).toContain(`& '${path.join(path.dirname(script), "node.exe")}' '${script}'`);
    expect(cmd).toContain("--plugin-dir");
    expect(cmd).not.toContain("--force");
  });
  it("gets hooks and tools from a folder of its own, and its events mean the same", () => {
    const files = cursorPluginFiles("run hook", { name: "drift_tasks", url: "http://127.0.0.1:1/task/t" });
    expect(JSON.parse(files["mcp.json"]!).mcpServers.drift_tasks.url).toBe("http://127.0.0.1:1/task/t");
    expect(JSON.parse(files["hooks/hooks.json"]!).hooks.stop).toEqual([{ command: "run hook" }]);
    expect(cursorPluginFiles("run hook")).not.toHaveProperty(["mcp.json"]);
    expect(["sessionStart", "beforeSubmitPrompt", "preToolUse", "stop"].map(mapAgentHookToStatus)).toEqual(["idle", "running", "running", "done"]);
    expect(isStrayHookAfterStop("done", "running", "beforeSubmitPrompt")).toBe(false);
    expect(hookSessionId({ conversation_id: SID })).toBe(SID);
  });
});

describe("agentHookCommand", () => {
  it("has no per-card values, so every card shares one trusted hook", () => {
    expect(HOOK).toBe(`ELECTRON_RUN_AS_NODE=1 '/Apps/Drift' '/data/drift-agent-hook.cjs'`);
  });
});

describe("buildAgentCommand", () => {
  it("codex: hooks via -c for each event, prompt last", () => {
    const cmd = buildAgentCommand({
      agent: "codex",
      cliPath: "/bin/codex",
      hookCommand: HOOK, approvalHook: codexApprovalHook(HOOK), platform: "darwin",
      initialPrompt: "fix the\nbug",
      addDirs: ["/x"],
    });
    expect(cmd.startsWith("'/bin/codex' -c ")).toBe(true);
    for (const e of ["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "Stop"]) {
      expect(cmd).toContain(`hooks.${e}=[{hooks=[{type="command",command=`);
    }
    expect(cmd).toContain(`--add-dir '/x'`);
    expect(cmd.endsWith(`'fix the bug'`)).toBe(true);
  });

  it("codex: resume leaves --add-dir out, which would end the CLI at once", () => {
    const input = { agent: "codex" as const, cliPath: "/bin/codex", hookCommand: HOOK, platform: "darwin" as const, addDirs: ["/x"] };
    expect(buildAgentCommand(input)).toContain("--add-dir");
    expect(buildAgentCommand({ ...input, resumeId: SID })).not.toContain("--add-dir");
  });

  it("codex: resume uses the subcommand and keeps the hooks", () => {
    const cmd = buildAgentCommand({
      agent: "codex",
      cliPath: "/bin/codex",
      hookCommand: HOOK, platform: "darwin",
      resumeId: SID,
    });
    expect(cmd.startsWith(`'/bin/codex' resume '${SID}' -c `)).toBe(true);
  });

  it("codex: hook command quotes survive TOML and the shell", () => {
    const cmd = buildAgentCommand({ agent: "codex", cliPath: "codex", hookCommand: HOOK, platform: "darwin" });
    // The shell sees single-quoted args; inner single quotes are escaped as '\''.
    expect(cmd).toContain(`command="ELECTRON_RUN_AS_NODE=1 '\\''/Apps/Drift'\\''`);
  });

  it("gemini: resume, extra dirs and an interactive first prompt", () => {
    expect(
      buildAgentCommand({
        agent: "gemini",
        cliPath: "/bin/gemini",
        hookCommand: HOOK, platform: "darwin",
        initialPrompt: "hi",
        addDirs: ["/a"],
      })
    ).toBe(`'/bin/gemini' --include-directories '/a' -i 'hi'`);
    expect(
      buildAgentCommand({ agent: "gemini", cliPath: "/bin/gemini", hookCommand: HOOK, platform: "darwin", resumeId: SID })
    ).toBe(`'/bin/gemini' --resume '${SID}'`);
  });
});

describe("Windows command lines", () => {
  const q = (s: string) => quoteForShell(s, "win32");

  it("quotes for PowerShell 5.1's native argument passing", () => {
    expect(q("it's")).toBe("'it''s'");
    expect(q('say "hi"')).toBe(`'say \\"hi\\"'`);
    expect(q("C:\\a b\\")).toBe("'C:\\a b\\\\'");
    expect(q("C:\\ab\\")).toBe("'C:\\ab\\'");
  });

  it.runIf(process.platform === "win32")("round-trips arguments through a real PowerShell", () => {
    const args = ['a "b" c', "it's $env:PATH `x`", "C:\\a b\\", 'k="v"', "line1\nline2 한글", "a;b|c&d", 'k="a b"', 'k="cmd /c \\"C:\\\\x y\\""'];
    const cmd = `& node -e 'process.stdout.write(Buffer.from(JSON.stringify(process.argv.slice(1))).toString(''base64''))' -- ${args.map(q).join(" ")}`;
    const out = execFileSync("powershell.exe", ["-NoProfile", "-Command", cmd], { encoding: "utf8" });
    const got = (JSON.parse(Buffer.from(out, "base64").toString("utf8")) as string[]).map((a) => a.trimEnd());
    expect(got).toEqual(args);
  });

  it.runIf(process.platform === "win32")("typographic quotes neither end the prompt nor run what follows", () => {
    const marker = "PWNED";
    const args = ["검색하면 ‘참가자 N명’으로", `’; Write-Output ${marker}; ‘`, "‚a‛ “b”"];
    const cmd = `& node -e 'process.stdout.write(Buffer.from(JSON.stringify(process.argv.slice(1))).toString(''base64''))' -- ${args.map(q).join(" ")}`;
    const out = execFileSync("powershell.exe", ["-NoProfile", "-Command", cmd], { encoding: "utf8" });
    expect(out).not.toContain(marker);
    const got = (JSON.parse(Buffer.from(out, "base64").toString("utf8")) as string[]).map((x) => x.trimEnd());
    expect(got).toEqual(args);
  });

  it("uses the call operator, and node for npm scripts", () => {
    expect(shellCall("C:\\x y\\claude.exe", "win32")).toMatch(/& 'C:\\x y\\claude\.exe'$/);
    expect(shellCall("C:\\n\\codex.js", "win32")).toMatch(/& node 'C:\\n\\codex\.js'$/);
  });

  it("follows an npm .cmd shim to the real script", () => {
    const shim = `"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*`;
    const js = "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js";
    expect(
      resolveWindowsCli(["C:\\npm\\codex", "C:\\npm\\codex.cmd"], () => shim, (p) => p === js)
    ).toBe(js);
    expect(resolveWindowsCli(["C:\\npm\\codex"], () => "", () => true)).toBeNull();
  });

  it("runs the hook through the .cmd wrapper, with no per-card value", () => {
    expect(agentHookCommand("C:\\D.exe", "C:\\u d\\drift-agent-hook.cmd", "win32")).toBe(
      `cmd.exe /d /c "C:\\u d\\drift-agent-hook.cmd"`
    );
    expect(windowsRelayWrapper("a.cjs")).toContain('"%DRIFT_EXEC%" "%~dp0a.cjs"');
  });
});

describe("mergeGeminiHooks", () => {
  it("adds Drift's hook to every event and keeps other hooks", () => {
    const other = { hooks: [{ type: "command", command: "orca-hook.sh" }] };
    const merged = mergeGeminiHooks(
      { mcpServers: { a: {} }, hooks: { BeforeAgent: [other] } },
      HOOK
    )!;
    expect(merged.mcpServers).toEqual({ a: {} });
    const hooks = merged.hooks as Record<string, unknown[]>;
    for (const e of GEMINI_HOOK_EVENTS) {
      expect(JSON.stringify(hooks[e])).toContain(DRIFT_HOOK_MARKER);
    }
    expect(hooks.BeforeAgent[0]).toEqual(other);
    expect(hooks.BeforeAgent).toHaveLength(2);
  });

  it("is idempotent and replaces an older Drift entry", () => {
    const once = mergeGeminiHooks({}, HOOK)!;
    expect(mergeGeminiHooks(once, HOOK)).toBeNull();
    const moved = mergeGeminiHooks(once, agentHookCommand("/New/Drift", "/data/drift-agent-hook.cjs", "darwin"))!;
    const groups = (moved.hooks as Record<string, unknown[]>).AfterAgent;
    expect(groups).toHaveLength(1);
    expect(JSON.stringify(groups)).toContain("/New/Drift");
  });
});

describe("hookSessionId", () => {
  it("reads session_id only when it is a UUID", () => {
    expect(hookSessionId({ session_id: SID })).toBe(SID);
    expect(hookSessionId({ session_id: "nope" })).toBeUndefined();
    expect(hookSessionId("text")).toBeUndefined();
  });
});

describe("resumableSessionId", () => {
  it("saves the id only once a turn has started", () => {
    expect(resumableSessionId("running", { session_id: SID })).toBe(SID);
    // Seen in the app: quitting Gemini before any message sends SessionEnd with an id.
    expect(resumableSessionId("done", { session_id: SID })).toBeUndefined();
    expect(resumableSessionId("idle", { session_id: SID })).toBeUndefined();
  });
});

describe("Codex Desktop and Drift sharing a home", () => {
  const command = (codexHome: string) => buildAgentCommand({
    agent: "codex", cliPath: "codex", hookCommand: HOOK, codexHome, resumeId: SID,
    extraArgs: ["-s", "read-only"], initialPrompt: "review once",
  });

  it("forks a conversation held by another writer, preserving the prompt and permissions", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "drift codex writer-"));
    const dir = path.join(home, "thread-writer-locks");
    mkdirSync(dir);
    const file = path.join(dir, SID + ".lock");
    try {
      expect(command(home)).toContain(" resume ");
      writeFileSync(file, "");
      const check = () => {
        const cmd = command(home);
        expect(cmd).toContain(` fork '${SID}'`);
        expect(cmd).not.toContain(" resume ");
        expect(cmd).toContain("read-only");
        expect(cmd).toContain("hooks.UserPromptSubmit");
        expect(cmd.match(/review once/g)).toHaveLength(1);
      };
      if (process.platform !== "win32") return check();
      // A real byte-range lock on an empty file, in a different process.
      const writer = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "$f=[IO.File]::Open($env:TEST_LOCK,'Open','ReadWrite','ReadWrite'); try { $f.Lock(0,1); [Console]::WriteLine('ready'); [Console]::ReadLine() } finally { $f.Dispose() }"],
        { windowsHide: true, env: { ...process.env, TEST_LOCK: file } });
      const closed = once(writer, "close");
      try {
        await Promise.race([once(writer.stdout, "data"), closed.then(() => { throw new Error("lock holder exited"); })]);
        check();
      } finally {
        writer.stdin.end("\n");
        await closed;
      }
      expect(command(home)).toContain(" resume ");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 15000);
});

describe("hasCodexSession", () => {
  it("finds a rollout file by id under sessions/<y>/<m>/<d>", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "drift-codex-"));
    const day = path.join(home, ".codex", "sessions", "2026", "12", "23");
    mkdirSync(day, { recursive: true });
    writeFileSync(path.join(day, `rollout-2026-12-23T11-47-32-${SID}.jsonl`), "{}");
    const prev = process.env.CODEX_HOME;
    delete process.env.CODEX_HOME;
    try {
      expect(hasCodexSession(SID, home)).toBe(true);
      expect(hasCodexSession("01a2a0cb-0000-7361-8c7d-46479b226c1d", home)).toBe(false);
    } finally {
      if (prev !== undefined) process.env.CODEX_HOME = prev;
    }
  });
});

describe("agent hook statuses", () => {
  it("SessionStart means ready for Codex / Gemini, not working", () => {
    expect(mapAgentHookToStatus("SessionStart")).toBe("idle");
    expect(mapHookToStatus("SessionStart")).toBe("running");
  });
  it.each([
    ["BeforeAgent", "running"],
    ["BeforeTool", "running"],
    ["AfterAgent", "done"],
  ] as const)("%s → %s", (event, status) => {
    expect(mapAgentHookToStatus(event)).toBe(status);
  });
  it("a new Gemini turn after done is not a stray hook", () => {
    expect(isStrayHookAfterStop("done", "running", "BeforeAgent")).toBe(false);
    expect(isStrayHookAfterStop("done", "running", "BeforeTool")).toBe(false);
  });
});
