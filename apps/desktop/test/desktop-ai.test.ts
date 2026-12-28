import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { MCP_SESSIONS_SOURCE } from "../electron/claude-host";
import { isBlockedApp } from "../electron/app-blocklist";
import {
  buildActionArgs,
  buildFindArgs,
  buildSnapshotArgs,
  collectSensitiveRefs,
  formatAdError,
  parseRef,
  resolveAgentDesktop,
} from "../electron/agent-desktop";
import { createDesktopAi } from "../electron/desktop-ai";
import type { AppControlPolicy } from "../electron/app-control-policy";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = mkdtempSync(path.join(tmpdir(), "drift-desktop-test-"));
  dirs.push(d);
  return d;
}

/** A fake agent-desktop CLI that logs its argv and prints canned envelopes. */
/** A stand-in CLI, installed the way npm installs one: a shell script, or a .cmd on Windows. */
function fakeAgentDesktop(dir: string): { bin: string; log: string } {
  const log = path.join(dir, "calls.log");
  const js = path.join(dir, "fake.cjs");
  const replies = {
    status: { data: { platform: "darwin", permissions: { accessibility: { state: "granted" } }, supported_surfaces: ["window", "menu"] } },
    "list-apps": { data: { apps: [{ name: "Notes" }] } },
    "list-windows": { data: [{ id: "w-1", app_name: "Notes", title: "Notes" }] },
    "list-surfaces": { data: { surfaces: [{ id: "w-1", type: "window" }] } },
    snapshot: {
      data: {
        app: "Notes",
        snapshot_id: "sabc123",
        ref_count: 2,
        complete: true,
        tree: {
          role: "window",
          name: "Notes",
          children: [
            { role: "button", name: "New", ref_id: "@sabc123:e1" },
            { role: "textfield", name: "Password", ref_id: "@sabc123:e2", states: ["secure"] },
          ],
        },
      },
    },
    click: { data: { action: "click", disposition: { delivery: "delivered_unverified", retry: "unsafe" } } },
    type: { data: { action: "type", disposition: { delivery: "delivered_verified", retry: "unsafe" }, post_state: { role: "textfield", value: "hello" } } },
  };
  writeFileSync(
    js,
    `const fs = require("node:fs");
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, argv.join(" ") + "\\n");
const cmd = argv[0] === "--headed" ? argv[1] : argv[0];
if (cmd === "type") fs.readFileSync(0);
const hit = ${JSON.stringify(replies)}[cmd];
console.log(JSON.stringify({ version: "2.7", ok: !!hit, command: cmd, ...(hit || { error: { code: "INVALID_ARGS", message: "unexpected command" } }) }));
`,
    "utf8"
  );
  const win = process.platform === "win32";
  const bin = path.join(dir, win ? "agent-desktop.cmd" : "agent-desktop");
  writeFileSync(bin, win ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, "utf8");
  chmodSync(bin, 0o755);
  return { bin, log };
}

function policyFor(): AppControlPolicy & { asked: string[] } {
  const asked: string[] = [];
  const allowed = new Set<string>();
  return {
    asked,
    isAllowed: (app) => allowed.has(app.toLowerCase()),
    async ensureAllowed(app: string) {
      asked.push(app);
      if (isBlockedApp(app)) {
        return `"${app}" is blocked for screen control (terminals, keychain, settings, Drift itself).`;
      }
      allowed.add(app.toLowerCase());
      return null;
    },
  };
}

describe("the Drift MCP script", () => {
  it("lists the board's tools and sends each call to the part of Drift that answers it", async () => {
    const file = path.join(tmp(), "mcp.cjs");
    writeFileSync(file, MCP_SESSIONS_SOURCE);
    const seen: Array<{ url?: string; body: unknown }> = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => { seen.push({ url: req.url, body: JSON.parse(body) }); res.end('{"text":"done"}'); });
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const child = spawn(process.execPath, [file], { env: { ...process.env, DRIFT_HOOK_PORT: String((server.address() as AddressInfo).port), DRIFT_CARD_ID: "card 1" }, stdio: ["pipe", "pipe", "inherit"] });
    try {
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      let id = 0;
      const ask = async (method: string, params: object = {}) => {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`);
        const answer = JSON.parse((await lines.next()).value as string);
        expect(answer.id).toBe(id);
        return answer.result;
      };
      const names: string[] = (await ask("tools/list")).tools.map((x: { name: string }) => x.name);
      const parts = {
        web: ["web_scroll", "pdf_view", "pdf_annotate", "pdf_goto", "pdf_locate", "pdf_clear", "pdf_compare", "pdf_refs"],
        screen: ["screen_apps", "screen_screenshot", "screen_click", "screen_type", "screen_key"],
        desktop: ["desktop_status", "desktop_surfaces", "desktop_snapshot", "desktop_find", "desktop_act"],
      };
      for (const [part, tools] of Object.entries(parts)) {
        expect(names).toEqual(expect.arrayContaining(tools));
        for (const name of tools) {
          expect(await ask("tools/call", { name, arguments: { app: "Notes" } })).toEqual({ content: [{ type: "text", text: "done" }] });
          expect(seen.at(-1)).toEqual({ url: `/mcp/card%201/${part}`, body: { tool: name, args: { app: "Notes" } } });
        }
      }
    } finally {
      child.kill();
      server.close();
    }
  }, 15_000);
});

describe("desktop block list", () => {
  it("blocks terminals, keychain, password managers, settings, Drift and Claude", () => {
    for (const app of ["Terminal", "iTerm2", "Warp", "Keychain Access", "System Settings", "1Password", "Bitwarden", "Drift", "Claude", "Activity Monitor"]) {
      expect(isBlockedApp(app)).toBe(true);
    }
    expect(isBlockedApp("Notes")).toBe(false);
    expect(isBlockedApp("Finder")).toBe(false);
    expect(isBlockedApp("Notes", "Terminal")).toBe(true);
  });
});

describe("buildActionArgs", () => {
  it("builds a headless click from a qualified ref", () => {
    expect(buildActionArgs({ action: "click", ref: "@sabc123:e1" })).toEqual({
      ok: true,
      argv: ["click", "@sabc123:e1"],
      ref: "@sabc123:e1",
    });
  });

  it("adds --headed only when requested", () => {
    const r = buildActionArgs({ action: "double-click", ref: "@sabc123:e1", headed: true });
    expect(r.ok && r.argv).toEqual(["--headed", "double-click", "@sabc123:e1"]);
  });

  it("rejects bare refs and unknown actions", () => {
    expect(buildActionArgs({ action: "click", ref: "e1" }).ok).toBe(false);
    expect(buildActionArgs({ action: "close-app", ref: "@sabc123:e1" }).ok).toBe(false);
    expect(buildActionArgs({ action: "launch", app: "Notes" }).ok).toBe(false);
  });

  it("sends type text via stdin and refuses password-like text", () => {
    const ok = buildActionArgs({ action: "type", ref: "@sabc123:e1", text: "hello" });
    expect(ok.ok && ok.argv).toEqual(["type", "@sabc123:e1", "--stdin"]);
    expect(ok.ok && ok.stdin).toBe("hello");

    const refused = buildActionArgs({ action: "type", ref: "@sabc123:e1", text: "my password is 1234" });
    expect(refused.ok).toBe(false);
    const refusedKo = buildActionArgs({ action: "set-value", ref: "@sabc123:e1", value: "비밀번호1234" });
    expect(refusedKo.ok).toBe(false);
  });

  it("builds set-value and select", () => {
    const sv = buildActionArgs({ action: "set-value", ref: "@sabc123:e1", value: "" });
    expect(sv.ok && sv.argv).toEqual(["set-value", "@sabc123:e1", "--stdin"]);
    const sel = buildActionArgs({ action: "select", ref: "@sabc123:e1", value: "Middle" });
    expect(sel.ok && sel.argv).toEqual(["select", "@sabc123:e1", "Middle"]);
  });

  it("requires app for press and never passes --force", () => {
    expect(buildActionArgs({ action: "press", combo: "cmd+s" }).ok).toBe(false);
    const r = buildActionArgs({ action: "press", combo: "cmd+s", app: "Notes" });
    expect(r.ok && r.argv).toEqual(["press", "cmd+s", "--app", "Notes"]);
    expect((buildActionArgs({ action: "press", combo: "cmd+q", app: "Notes", force: true }) as { argv: string[] }).argv).not.toContain("--force");
  });

  it("builds scroll and timeout flags", () => {
    const r = buildActionArgs({ action: "scroll", ref: "@sabc123:e1", direction: "up", amount: 5, timeout_ms: 1000 });
    expect(r.ok && r.argv).toEqual(["scroll", "@sabc123:e1", "--direction", "up", "--amount", "5", "--timeout-ms", "1000"]);
  });
});

describe("snapshot/find args and sensitive refs", () => {
  it("defaults snapshot to interactive + compact", () => {
    const r = buildSnapshotArgs({ app: "Notes" });
    expect(r.ok && r.argv).toEqual(["snapshot", "--app", "Notes", "-i", "--compact"]);
  });

  it("supports skeleton/root/surface/window options", () => {
    const r = buildSnapshotArgs({ app: "Notes", window_id: "w-1", skeleton: true, root: "@s1:e2", surface: "menu", max_depth: 4 });
    expect(r.ok && r.argv).toEqual([
      "snapshot", "--app", "Notes", "--window-id", "w-1", "-i", "--compact", "--skeleton",
      "--root", "@s1:e2", "--surface", "menu", "--max-depth", "4",
    ]);
  });

  it("builds find queries", () => {
    const r = buildFindArgs({ app: "Notes", role: "button", name: "New", exact: true, first: true });
    expect(r.ok && r.argv).toEqual(["find", "--app", "Notes", "--role", "button", "--name", "New", "--exact", "--first"]);
  });

  it("marks secure and password-named fields", () => {
    const refs = collectSensitiveRefs({
      role: "window",
      children: [
        { role: "textfield", name: "Search", ref_id: "@s1:e1" },
        { role: "textfield", name: "Password", ref_id: "@s1:e2" },
        { role: "textfield", name: "PIN", ref_id: "@s1:e3", states: ["secure"] },
      ],
    });
    expect([...refs].sort()).toEqual(["@s1:e2", "@s1:e3"]);
  });

  it("parses qualified refs", () => {
    expect(parseRef("@sabc123:e12")).toEqual({ snapshotId: "sabc123", key: "e12" });
    expect(parseRef("@e12")).toBeNull();
    expect(parseRef("sabc123:e12")).toBeNull();
  });

  it("adds permission guidance to PERM_DENIED errors", () => {
    const msg = formatAdError({
      ok: false,
      error: { code: "PERM_DENIED", message: "Accessibility permission is required" },
    });
    expect(msg).toContain("agent-desktop permissions --guide");
  });
});

describe("resolveAgentDesktop", () => {
  it("prefers DRIFT_AGENT_DESKTOP_BIN", () => {
    const dir = tmp();
    const bin = path.join(dir, "agent-desktop");
    writeFileSync(bin, "#!/bin/sh\n", "utf8");
    chmodSync(bin, 0o755);
    const loc = resolveAgentDesktop({ env: { DRIFT_AGENT_DESKTOP_BIN: bin }, home: dir, cwd: dir, usePathLookup: false });
    expect(loc).toEqual({ ok: true, path: bin, source: "env" });
  });

  it("prefers the bundled copy over local and global installs", () => {
    const dir = tmp();
    const bundled = path.join(dir, "bundled");
    mkdirSync(bundled, { recursive: true });
    const bin = path.join(bundled, "agent-desktop");
    writeFileSync(bin, "#!/bin/sh\n", "utf8");
    chmodSync(bin, 0o755);
    const loc = resolveAgentDesktop({ env: {}, home: dir, cwd: dir, platform: "linux", bundledDirs: [bundled], usePathLookup: false });
    expect(loc).toEqual({ ok: true, path: bin, source: "bundled" });
  });

  it("finds a local node_modules/.bin install", () => {
    const dir = tmp();
    const binDir = path.join(dir, "node_modules", ".bin");
    mkdirSync(binDir, { recursive: true });
    const bin = path.join(binDir, "agent-desktop");
    writeFileSync(bin, "#!/bin/sh\n", "utf8");
    chmodSync(bin, 0o755);
    const loc = resolveAgentDesktop({ env: {}, home: dir, cwd: dir, platform: "linux", usePathLookup: false });
    expect(loc.ok && loc.path).toBe(bin);
  });

  it("reports not found when nothing is installed", () => {
    const dir = tmp();
    const loc = resolveAgentDesktop({ env: {}, home: dir, cwd: dir, platform: "linux", usePathLookup: false });
    expect(loc.ok).toBe(false);
  });
});

describe("createDesktopAi", () => {
  it("returns install guidance when the CLI is missing", async () => {
    const dir = tmp();
    const ai = createDesktopAi({
      policy: policyFor(),
      resolve: () => ({ ok: false, searched: [] }),
      extraDirs: () => [dir],
    });
    const status = await ai.handleTool("c", "desktop_status", {});
    expect(status.text).toContain("npm install -g agent-desktop");
    const snap = await ai.handleTool("c", "desktop_snapshot", { app: "Notes" });
    expect(snap.error).toContain("not installed");
  });

  it("blocks blocked apps before running the CLI", async () => {
    const dir = tmp();
    const { bin, log } = fakeAgentDesktop(dir);
    const ai = createDesktopAi({
      policy: policyFor(),
      resolve: () => ({ ok: true, path: bin, source: "env" }),
    });
    const r = await ai.handleTool("c", "desktop_snapshot", { app: "Terminal" });
    expect(r.error).toContain("blocked");
    expect(() => readFileSync(log, "utf8")).toThrow();
  });

  it("snapshots, records sensitive refs, refuses typing into a secure field, then allows a regular click", async () => {
    const dir = tmp();
    const { bin, log } = fakeAgentDesktop(dir);
    const policy = policyFor();
    const ai = createDesktopAi({
      policy,
      resolve: () => ({ ok: true, path: bin, source: "env" }),
    });

    const snap = await ai.handleTool("c", "desktop_snapshot", { app: "Notes" });
    expect(snap.error).toBeUndefined();
    expect(snap.text).toContain("@sabc123:e1");
    expect(policy.asked).toEqual(["Notes"]);

    const secret = await ai.handleTool("c", "desktop_act", {
      action: "type",
      ref: "@sabc123:e2",
      text: "hello",
    });
    expect(secret.error).toContain("secure/password field");

    const click = await ai.handleTool("c", "desktop_act", { action: "click", ref: "@sabc123:e1" });
    expect(click.error).toBeUndefined();
    expect(click.text).toContain("delivered_unverified");

    const typed = await ai.handleTool("c", "desktop_act", { action: "type", ref: "@sabc123:e1", text: "hello" });
    expect(typed.error).toBeUndefined();

    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("snapshot --app Notes");
    expect(calls).toContain("click @sabc123:e1");
    expect(calls).toContain("type @sabc123:e1 --stdin");
    expect(calls).not.toContain("type @sabc123:e2");
  });

  it("serves status, surfaces and find", async () => {
    const dir = tmp();
    const { bin } = fakeAgentDesktop(dir);
    const ai = createDesktopAi({
      policy: policyFor(),
      resolve: () => ({ ok: true, path: bin, source: "env" }),
    });
    const status = await ai.handleTool("c", "desktop_status", {});
    expect(status.text).toContain('"platform": "darwin"');
    const surfaces = await ai.handleTool("c", "desktop_surfaces", {});
    expect(surfaces.text).toContain("Notes");
    const appSurfaces = await ai.handleTool("c", "desktop_surfaces", { app: "Notes" });
    expect(appSurfaces.text).toContain("surfaces");
  });
});
