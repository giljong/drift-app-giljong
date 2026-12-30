/**
 * Everything a task needs to run, put together without Electron and without a window: the task engine, the terminals of
 * the AIs, their hooks and tools. What only a computer with a screen can do is refused by name, never passed over.
 */
import { rm } from "node:fs/promises";
import path from "node:path";
import type { IpcMain } from "electron";
import { localShellEnv } from "@drift/host-local";
import { createClaudeHost, PARENT_SESSION_VARS, type ClaudeAgentStatus } from "../claude-host";
import { detectAgentCli, findProgram } from "../agent-cli";
import { ownCliPath } from "../cli-paths";
import { killTree } from "../git-worker";
import { registerVerifyIpc } from "../verify-runner";
import { loginOf } from "../support/health";
import { accountEnv } from "../ai-accounts";
import type { DocWindow } from "../doc-window";
import type { SecretStore } from "../secret-store";
import type { Task, TaskAgent } from "../../src/shared/task-core";
import type { TaskNotice } from "../tasks/engine";
import { createTaskService, type TaskService } from "../tasks/service";
import { createSessionOpener } from "../tasks/sessions";
import { createTerminals, type TerminalNews } from "../tasks/terminals";
import { touchesKeys } from "./key-file";

type Handler = (e: unknown, ...args: unknown[]) => unknown;

/** Nothing here keeps a key of an AI service: a readable file would be the only place for it. */
const noSecrets = {
  ready: async () => undefined, available: async () => false, has: () => false, get: () => "", set: async (_name: string, value: string) => !value,
} satisfies SecretStore;
const noScreen = async (): Promise<never> => { throw new Error("no_screen"); };
const noDocs = { pdfText: noScreen, picture: async () => null, pdfFromHtmlFile: noScreen, pdfFromHtml: noScreen } satisfies DocWindow;

export function createHostCore(deps: {
  dataDir: string;
  /** Where tasks without a folder keep their files. */
  workFolder: string;
  locale: () => "ko" | "en";
  /** News of the task service, under the names the windows know. */
  send: (channel: string, payload: unknown) => void;
  terminal?: (n: TerminalNews) => void;
  notify?: (task: Task, kind: TaskNotice) => void;
}) {
  let service: TaskService | null = null;
  const channels = new Map<string, Handler>();
  const add = (channel: string, fn: Handler): void => void channels.set(channel, fn);
  const ipc = { handle: add, on: add } as unknown as IpcMain;

  const terminals = createTerminals({
    service: () => service,
    end: (backend) => {
      if (process.platform === "win32" && backend.pid) void killTree(backend.pid).then(() => backend.dispose());
      else void backend.dispose();
    },
    news: deps.terminal,
  });

  const claude = createClaudeHost({
    hooksDir: () => path.join(deps.dataDir, "claude-hooks"),
    userDataDir: () => deps.dataDir,
    onHook: (p) => {
      terminals.status(p.cardId, p.status);
      service?.onHook(p.cardId, p.status, p.event, p.agentSessionId, p.raw);
    },
    onUsage: (p) => {
      if (p.costUsd) service?.noteCost(p.cardId, p.costUsd);
      if (p.fiveHour || p.sevenDay) service?.noteClaudeUse(p.cardId, p);
      // A resumed session sends no hook until its next turn; its statusline does.
      if (service?.sessionOf(p.cardId) === "starting") service.signal(p.cardId, { type: "idle" });
    },
    aiRelay: async (req, res, token, rest, search) => service?.aiRelay(req, res, token, rest, search),
    runIsOver: (run) => service?.runIsOver(run) ?? false,
    askPermission: (cardId, raw) => service?.askPermission(cardId, raw) ?? Promise.resolve(null),
    boardGit: () => null,
    beforeGitTool: (id, raw) => service?.beforeGitTool(id, raw),
    gitResult: (id, action, ok) => service?.gitResult(id, action, ok),
    taskRpc: (token, msg) => service?.rpc(token, msg) ?? Promise.resolve(null),
    // Between cards of a board: there is none.
    writeToTab: () => false,
    listOtherSessions: () => [],
  });

  const findTool = (agent: TaskAgent): string | null => {
    if (agent === "acp") return null;
    if (agent === "opencode") return ownCliPath(agent) || findProgram(agent, localShellEnv());
    const r = agent === "claude" ? claude.detectClaudeCli() : detectAgentCli(agent, localShellEnv());
    return r.ok ? r.path : null;
  };
  const sessions = createSessionOpener({ host: () => claude, service: () => service, adopt: terminals.adopt });
  const { runChecks } = registerVerifyIpc(ipc, { dataDir: () => deps.dataDir });

  service = createTaskService({
    dataDir: () => deps.dataDir,
    send: (channel, payload) => { deps.send(channel, payload); return true; },
    openSession: async (req) => (await sessions.open({ cardId: req.cardId, cwd: req.cwd, title: `${req.taskId} ${req.title}`.slice(0, 60), sessionId: req.sessionId })) ?? { error: "This task is gone." },
    writeToCard: terminals.write,
    closeCard: terminals.close,
    verify: runChecks,
    webTool: async () => ({ error: "This computer has no screen. Report what needs one as unverified." }),
    agentInstalled: (agent) => findTool(agent) !== null,
    shellEnv: () => {
      const env = localShellEnv();
      for (const k of Object.keys(env)) if (PARENT_SESSION_VARS.includes(k) || k.startsWith("DRIFT_")) delete env[k];
      return env;
    },
    hosts: () => [],
    locale: deps.locale,
    cardPid: terminals.pid,
    cardState: (cardId, _agent, state) => terminals.status(cardId, ({ working: "running", attention: "waiting", idle: "done" } as const)[state] satisfies ClaudeAgentStatus),
    signedOut: async (agent, configDir) => {
      const cli = findTool(agent);
      const env = localShellEnv();
      const status = cli ? await loginOf(agent, cli, configDir && (agent === "claude" || agent === "codex") ? accountEnv(env, agent, configDir) : env) : "unknown";
      if (agent === "claude" && status === "unknown") throw new Error("Claude login status unavailable");
      return status === "out";
    },
    notify: (task, kind) => deps.notify?.(task, kind),
    upload: async () => ({ error: "not_here" }),
    reveal: () => undefined,
    // Without a desktop there is no trash; the service asks before it comes to this.
    trash: (file) => rm(file, { recursive: true, force: true }),
    docs: noDocs,
    secrets: noSecrets,
    workFolder: () => deps.workFolder,
    notHere: (folder) => touchesKeys(deps.dataDir, folder),
    pickFiles: async () => [],
    saveCopy: async () => false,
    openFile: async () => false,
    team: { claim: async () => ({ error: "not_here" }), release: () => undefined, noteTasks: () => undefined, change: async () => ({ error: "not_here" }) } as never,
  });
  service.registerIpc(ipc);

  return {
    service,
    terminals,
    findTool,
    ready: () => claude.startServer(),
    /** The same functions a window of Drift reaches. Who may call which is decided by the connection. */
    call: async (channel: string, ...args: unknown[]): Promise<unknown> => {
      const fn = channels.get(channel);
      if (!fn) throw new Error("unknown_channel");
      return fn({}, ...args);
    },
    dispose(): void {
      service?.dispose();
      terminals.dispose();
      claude.stop();
    },
  };
}
export type HostCore = ReturnType<typeof createHostCore>;
