/** Connects the task engine to Electron: files, git, PTYs, the board and IPC. */
import type { IpcMain } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import {
  normalizeSettings,
  shareText,
  type AccountState,
  type AgentProfile,
  type LocalVerify,
  type Task,
  type TaskAgent,
  type TaskSettings,
  isQaRole,
} from "../../src/shared/task-core";
import type { ClaudeAgentStatus } from "../claude-hooks";
import { addWorktree } from "../claude-projects";
import { createTaskEngine, type EngineState, type OpenRequest, type SessionSignal, type TaskNotice } from "./engine";
import { changeDetails, changedFiles, gitPlace, takeSnapshot, testedFiles } from "./git-tree";
import { buildTaskLaunch, geminiTaskSettings, type TaskLaunch } from "./launch";
import { claudeErrorKind, claudeLimitReset, codexTurnEnd, sessionTail } from "./session-log";
import { handleRpc, toolsFor, type ToolResult } from "./tools";
import { createUsageReader, type TaskUsage } from "./usage";

/** What the renderer sees: everything but the file lists of the trees (can be large). */
export type TaskView = Omit<Task, "baseline" | "reviewed">;

export type TaskAction =
  | "pause" | "resume" | "cancel" | "retry" | "start" | "recheck" | "fix" | "accept" | "archive" | "unarchive" | "session" | "wait" | "check" | "origin-seen" | "origin-tell";

export type TaskOpenRequest = OpenRequest & { reqId: string };

export type TasksState = {
  tasks: TaskView[];
  settings: TaskSettings;
  /** Installed CLIs on this computer. */
  agents: Record<TaskAgent, boolean>;
  /** What the CLIs reported about each login (accountKey). */
  accounts: Record<string, AccountState>;
};

export type TaskEvidence =
  | { kind: "image"; dataUrl: string; path: string }
  | { kind: "text"; text: string; path: string }
  | { error: string };

type Deps = {
  dataDir: () => string;
  send: (channel: string, payload: unknown) => boolean;
  writeToCard: (cardId: string, data: string) => boolean;
  /** End a card's terminal with everything that runs in it. */
  closeCard: (cardId: string) => void;
  verify: (cwd: string) => Promise<LocalVerify>;
  webTool: (cardId: string, tool: string, args: unknown) => Promise<ToolResult>;
  agentInstalled: (agent: TaskAgent) => boolean;
  notify: (task: Task, kind: TaskNotice) => void;
  upload: (req: { channels: string[]; name: string; text: string }) => Promise<{ ok: true } | { error: string }>;
  reveal: (file: string) => void;
};

type PlanWindow = { usedPercent: number; resetsAt?: number };

/** PTY input that a TUI takes as one paste, then submits. */
const pasteOf = (text: string): string => `\x1b[200~${text.replace(/\x1b/g, "")}\x1b[201~`;

export function createTaskService(deps: Deps) {
  const dir = () => path.join(deps.dataDir(), "tasks");
  const stateFile = () => path.join(dir(), "state.json");
  const settingsFile = () => path.join(dir(), "settings.json");

  function writeJson(file: string, value: unknown): void {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value), "utf8");
    renameSync(tmp, file);
  }

  function load(): EngineState {
    const file = stateFile();
    if (!existsSync(file)) return { seq: 0, tasks: [] };
    try {
      const o = JSON.parse(readFileSync(file, "utf8")) as EngineState;
      if (Array.isArray(o.tasks) && typeof o.seq === "number") return o;
      throw new Error("unexpected shape");
    } catch (err) {
      // Keep the unreadable file: starting empty must not erase the user's tasks.
      try {
        renameSync(file, `${file}.broken-${Date.now()}`);
      } catch {
        /* leave it */
      }
      console.error("[tasks] state could not be read", err);
      return { seq: 0, tasks: [] };
    }
  }

  let settings: TaskSettings = (() => {
    try {
      return normalizeSettings(JSON.parse(readFileSync(settingsFile(), "utf8")));
    } catch {
      return normalizeSettings({});
    }
  })();

  let pending: EngineState | null = null;
  let saveTimer: NodeJS.Timeout | null = null;
  function flushSave(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (!pending) return;
    try {
      writeJson(stateFile(), pending);
      pending = null;
    } catch (err) {
      console.error("[tasks] state could not be saved", err);
    }
  }

  const view = (t: Task): TaskView => {
    const { baseline: _omit, reviewed: _omit2, ...rest } = t;
    return rest;
  };

  const opening = new Map<string, (r: { ok: true } | { error: string }) => void>();
  const usage = createUsageReader();

  const taskDir = (taskId: string): string => {
    const [root, ...rest] = taskId.split(".");
    const p = path.join(dir(), "files", root!, rest.join(".") || "lead");
    mkdirSync(p, { recursive: true });
    return p;
  };

  const engine = createTaskEngine({
    settings: () => settings,
    load,
    save: (s) => {
      pending = s;
      saveTimer ??= setTimeout(flushSave, 300);
    },
    changed: (rootIds) => {
      deps.send("tasks:changed", {
        roots: rootIds.map((id) => ({ id, tasks: engine.family(id).map(view) })),
        accounts: engine.accounts(),
      });
    },
    open: (req) =>
      new Promise((resolve) => {
        const reqId = randomUUID();
        const timer = setTimeout(() => {
          opening.delete(reqId);
          resolve({ error: "The Drift window did not open the session." });
        }, 45_000);
        opening.set(reqId, (r) => {
          clearTimeout(timer);
          opening.delete(reqId);
          resolve(r);
        });
        const payload: TaskOpenRequest = { ...req, reqId };
        if (!deps.send("tasks:open", payload)) {
          opening.get(reqId)?.({ error: "The Drift window is not open." });
        }
      }),
    send: (cardId, text) => {
      if (!deps.writeToCard(cardId, pasteOf(text))) return false;
      setTimeout(() => deps.writeToCard(cardId, "\r"), 300);
      return true;
    },
    pressEnter: (cardId) => void deps.writeToCard(cardId, "\r"),
    interrupt: (cardId) => void deps.writeToCard(cardId, "\x1b"),
    snapshot: takeSnapshot,
    close: deps.closeCard,
    // Claude says it in a hook (onHook); Codex only in its log.
    turnError: async (s) => {
      if (s.agent !== "codex") return null;
      const end = await codexTurnEnd(s);
      engine.noteAccount(s, end.windows.map((w) => ({ name: `${w.windowMinutes}m`, usedPercent: w.usedPercent, ...(w.resetsAt ? { resetsAt: w.resetsAt * 1000 } : {}) })));
      return end.error;
    },
    sessionTail,
    gitPlace,
    changedFiles,
    changeDetails,
    testedFiles,
    verify: deps.verify,
    addWorktree: (repo, branch) => addWorktree(repo, branch),
    taskDir,
    freePort: () =>
      new Promise((resolve, reject) => {
        const s = createServer();
        s.once("error", reject);
        s.listen(0, "127.0.0.1", () => {
          const a = s.address();
          s.close(() => resolve(a && typeof a === "object" ? a.port : 0));
        });
      }),
    // Remote profiles exist in the model only; never run one on this computer instead.
    usable: (p: AgentProfile) => p.runtime.kind === "local" && deps.agentInstalled(p.agent),
    notify: deps.notify,
    newId: randomUUID,
  });

  // ── called by the hook server / PTY layer ─────────────────────────────

  /** Flags for a task's card, or null for any other card. */
  function launchFor(cardId: string): {
    agent: TaskAgent;
    sessionId: string;
    prompt: string;
    addDirs: string[];
    build: (port: number) => TaskLaunch;
  } | null {
    const spec = engine.launchFor(cardId);
    if (!spec) return null;
    return {
      agent: spec.agent,
      sessionId: spec.sessionId,
      prompt: spec.prompt,
      addDirs: spec.agent === "claude" ? [] : spec.addDirs,
      build: (port) => {
        const l = buildTaskLaunch(spec, `http://127.0.0.1:${port}/task/${spec.token}`);
        if (spec.agent === "gemini") {
          const file = path.join(taskDir(spec.taskId), "gemini-settings.json");
          writeFileSync(file, geminiTaskSettings(l.mcpUrl), "utf8");
          l.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = file;
        }
        return l;
      },
    };
  }

  function onHook(cardId: string, status: ClaudeAgentStatus, event: string, agentSessionId?: string, raw?: unknown): void {
    const task = engine.taskByCard(cardId);
    if (!task) return;
    if (agentSessionId) engine.signal(cardId, { type: "session-id", id: agentSessionId });
    if (event === "StopFailure") {
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const error = String(o.error ?? "unknown");
      const text = [o.error_details, o.last_assistant_message, error].map((x) => (typeof x === "string" ? x.trim() : "")).find(Boolean)!.slice(0, 300);
      const kind = claudeErrorKind(error);
      const session = task.sessions.at(-1);
      void (kind === "limit" && session ? claudeLimitReset(session) : Promise.resolve(undefined)).then((resetsAt) =>
        engine.signal(cardId, { type: "error", error: { kind, text, ...(resetsAt ? { resetsAt } : {}) } })
      );
      return;
    }
    const s: SessionSignal =
      event === "SessionStart"
        ? { type: "idle" }
        : status === "running"
          ? { type: "working" }
          : status === "waiting"
            ? { type: "attention", text: "prompt" }
            : { type: "idle" };
    engine.signal(cardId, s);
  }

  /** One MCP message of a task session. Null = nothing to answer. */
  function rpc(token: string, msg: Record<string, unknown>): Promise<object | null> {
    const t = engine.taskByToken(token);
    return handleRpc(msg, {
      tools: t ? toolsFor(t.role, t.policy.delegation === "auto") : null,
      onMeta: (meta) => {
        // Codex names its session here; its hooks need a trust step first.
        const turn = meta["x-codex-turn-metadata"] as { session_id?: unknown } | undefined;
        const card = t?.sessions.at(-1)?.cardId;
        if (card && typeof turn?.session_id === "string") {
          engine.signal(card, { type: "session-id", id: turn.session_id });
        }
      },
      call: async (name, args) => {
        if (!name.startsWith("web_")) return engine.callTool(token, name, args);
        const card = t?.sessions.at(-1)?.cardId;
        if (!t || !card) return { error: "No session." };
        const r = await deps.webTool(card, name, args);
        if (r.image && name === "web_screenshot") {
          const ext = r.image.mimeType === "image/png" ? "png" : "jpg";
          const file = path.join(taskDir(t.id), `screen-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`);
          try {
            writeFileSync(file, Buffer.from(r.image.data, "base64"));
            engine.addEvidence(token, file);
            r.text = `${r.text ?? ""}\nSaved: ${file}`;
          } catch (err) {
            console.error("[tasks] screenshot could not be saved", err);
          }
        }
        return r;
      },
    });
  }

  // ── renderer ──────────────────────────────────────────────────────────

  function act(action: TaskAction, id: string): unknown {
    switch (action) {
      case "pause": return engine.pause(id);
      case "resume": return engine.resume(id);
      case "cancel": return engine.cancel(id);
      case "retry": return engine.retry(id);
      case "start": return engine.startNow(id);
      case "recheck": return engine.recheck(id);
      case "fix": return engine.requestFix(id);
      case "accept": return engine.accept(id);
      case "archive": return engine.archive(id, true);
      case "unarchive": return engine.archive(id, false);
      case "session": return engine.showSession(id);
      case "wait": return engine.waitForReset(id);
      case "check": return engine.checkCurrent(id).then(() => ({ ok: true }));
      case "origin-seen": return engine.originSeen(id, false);
      case "origin-tell": return engine.originSeen(id, true);
      default: return { error: "unknown_action" };
    }
  }

  const inside = (base: string, file: string): boolean => {
    try {
      const rel = path.relative(realpathSync(base), realpathSync(file));
      return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    } catch {
      return false;
    }
  };

  /** Evidence is named by AIs: only files of this task or its project open. */
  function evidencePath(taskId: string, raw: string): string | null {
    const t = engine.get(taskId);
    if (!t) return null;
    const bases = [path.join(dir(), "files", t.rootId), t.cwd, t.projectDir];
    const candidates = path.isAbsolute(raw) ? [raw] : [taskDir(t.id), t.cwd].map((b) => path.join(b, raw));
    return candidates.find((f) => existsSync(f) && bases.some((b) => inside(b, f))) ?? null;
  }

  async function evidence(taskId: string, raw: string): Promise<TaskEvidence> {
    const file = evidencePath(taskId, raw);
    if (!file || !statSync(file).isFile()) return { error: "not_found" };
    const mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" }[
      path.extname(file).slice(1).toLowerCase()
    ];
    if (statSync(file).size > 20 * 1024 * 1024) return { error: "too_big" };
    const buf = await readFile(file);
    if (mime) return { kind: "image", dataUrl: `data:${mime};base64,${buf.toString("base64")}`, path: file };
    if (buf.subarray(0, 4096).includes(0)) return { error: "binary" };
    return { kind: "text", text: buf.toString("utf8").slice(0, 200_000), path: file };
  }

  // Looking for a missing CLI runs `where` synchronously (~100 ms), and the
  // renderer reads the state on every task event.
  let agents: { at: number; value: TasksState["agents"] } | null = null;
  function agentsInstalled(): TasksState["agents"] {
    if (!agents || Date.now() - agents.at > 60_000) {
      const value = {
        claude: deps.agentInstalled("claude"),
        codex: deps.agentInstalled("codex"),
        gemini: deps.agentInstalled("gemini"),
      };
      agents = { at: Date.now(), value };
    }
    return agents.value;
  }

  function registerIpc(ipc: IpcMain): void {
    ipc.handle("tasks:state", (): TasksState => ({
      tasks: engine.list().map(view),
      settings,
      agents: agentsInstalled(),
      accounts: engine.accounts(),
    }));
    ipc.handle("tasks:create", (_e, input) => {
      const cwd = typeof input?.cwd === "string" ? input.cwd.trim() : "";
      if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) return { error: "no_folder" };
      return engine.create({ ...input, cwd: path.resolve(cwd) });
    });
    ipc.handle("tasks:act", (_e, p: { action: TaskAction; id: string }) => act(p?.action, String(p?.id ?? "")));
    ipc.handle("tasks:instruct", (_e, p: { id: string; text: string }) => engine.instruct(String(p?.id ?? ""), String(p?.text ?? "")));
    ipc.handle("tasks:handoff", (_e, p: { id: string; profileId: string }) => engine.handoff(String(p?.id ?? ""), String(p?.profileId ?? "")));
    ipc.handle("tasks:take-proposal", (_e, p: { id: string; proposalId: string }) =>
      engine.takeProposal(String(p?.id ?? ""), String(p?.proposalId ?? ""))
    );
    ipc.handle("tasks:settings", (_e, raw): TaskSettings => {
      settings = normalizeSettings(raw);
      writeJson(settingsFile(), settings);
      void engine.tick();
      return settings;
    });
    ipc.handle("tasks:usage", (): Promise<TaskUsage> => usage.collect(engine.list()));
    ipc.handle("tasks:evidence", (_e, p: { id: string; file: string }) => evidence(String(p?.id ?? ""), String(p?.file ?? "")));
    ipc.handle("tasks:reveal", (_e, p: { id: string; file: string }) => {
      const file = evidencePath(String(p?.id ?? ""), String(p?.file ?? ""));
      if (file) deps.reveal(file);
      return Boolean(file);
    });
    ipc.handle("tasks:share-preview", (_e, id: string) => {
      const t = engine.get(String(id));
      return t ? shareText(t) : "";
    });
    // Only what the user saw and confirmed in the preview leaves this computer.
    ipc.handle("tasks:share", async (_e, p: { id: string; channel: string; name: string; text: string }) => {
      const r = await deps.upload({ channels: [String(p.channel)], name: String(p.name), text: String(p.text) });
      if ("error" in r) return r;
      return engine.markShared(p.id, { at: Date.now(), channel: p.channel, name: p.name });
    });
    ipc.on("tasks:opened", (_e, p: { reqId: string; error?: string }) => {
      opening.get(p?.reqId)?.(p.error ? { error: p.error } : { ok: true });
    });
  }

  return {
    registerIpc,
    launchFor,
    onHook,
    rpc,
    signal: engine.signal,
    syncOrigins: engine.syncOrigins,
    noteCost: engine.noteCost,
    /** Plan use a Claude statusline showed: of a task's account, or of the default one. */
    noteClaudeUse(cardId: string, u: { fiveHour?: PlanWindow; sevenDay?: PlanWindow }): void {
      const s = engine.taskByCard(cardId)?.sessions.at(-1);
      const row = (name: string, w?: PlanWindow) => (w ? [{ name, usedPercent: w.usedPercent, ...(w.resetsAt ? { resetsAt: w.resetsAt * 1000 } : {}) }] : []);
      engine.noteAccount({ agent: "claude", configDir: s?.configDir }, [...row("5h", u.fiveHour), ...row("7d", u.sevenDay)]);
    },
    isTaskCard: (cardId: string): boolean => Boolean(engine.taskByCard(cardId)),
    /** A session that checks someone else's work: nothing else may be put into it. */
    isReviewer: (cardId: string): boolean => isQaRole(engine.taskByCard(cardId)?.role ?? "lead"),
    sessionOf: (cardId: string) => engine.taskByCard(cardId)?.session,
    agentOf: (cardId: string) => engine.taskByCard(cardId)?.agent,
    dispose(): void {
      engine.dispose();
      flushSave();
    },
  };
}

export type TaskService = ReturnType<typeof createTaskService>;
