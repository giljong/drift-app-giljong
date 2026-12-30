/**
 * Opens the session of a task: its brief, tools and flags come from the engine, the process from the AI host.
 * No window is needed. The board only shows a session that is open already.
 */
import path from "node:path";
import type { LocalPtyBackend } from "@drift/host-local";
import type { ClaudeHost } from "../claude-host";
import { isAgentKind } from "../agent-cli";
import type { TaskAgent } from "../../src/shared/task-core";
import type { TaskService } from "./service";

export type OpenedSession = { cardId: string; tabId: string; sessionId: string; agent: TaskAgent; title: string; cwd: string; cols: number; rows: number; backend: LocalPtyBackend };
export type OpenInput = { cardId: string; cwd: string; title: string; sessionId?: string; cols?: number; rows?: number };

/** `null`: the card belongs to no task. */
export type SessionAnswer = OpenedSession | { error: string } | null;

export function createSessionOpener(deps: {
  host: () => Pick<ClaudeHost, "startServer" | "getHookPort" | "openSession">;
  service: () => Pick<TaskService, "launchFor" | "signal"> | null;
  /** Takes the terminal over, in place of the one the card had. */
  adopt: (s: OpenedSession) => void;
}) {
  const opening = new Map<string, Promise<SessionAnswer>>();

  async function start(input: OpenInput): Promise<SessionAnswer> {
    const { cardId } = input;
    const host = deps.host();
    await host.startServer();
    const task = deps.service()?.launchFor(cardId);
    if (!task || "error" in task) return task ?? null;
    if (!task.wanted()) return { error: "stopped" };
    const cwd = path.resolve(input.cwd);
    const cols = Math.max(2, Math.floor(input.cols ?? 120));
    const rows = Math.max(1, Math.floor(input.rows ?? 30));
    const acp = await task.acp?.(host.getHookPort());
    const r = acp
      ? acp.ok ? { ...acp, tabId: acp.backend.id, sessionId: "" } : acp
      : await host.openSession({
          task: { prompt: task.prompt, build: task.build },
          cardId, cwd, cols, rows,
          sessionId: task.sessionId || input.sessionId,
          addDirs: task.addDirs,
          ...(isAgentKind(task.agent) ? { agent: task.agent } : {}),
        });
    if (!r.ok) return { error: r.error };
    if (!task.wanted()) {
      void r.backend.dispose();
      return { error: "stopped" };
    }
    const s: OpenedSession = { cardId, tabId: r.tabId, sessionId: r.sessionId, agent: task.agent, title: input.title, cwd, cols, rows, backend: r.backend };
    deps.adopt(s);
    if (r.sessionId) deps.service()?.signal(cardId, { type: "session-id", id: r.sessionId });
    return s;
  }

  return {
    /** Asked by the engine and by the board at the same time, it is opened once. */
    open(input: OpenInput): Promise<SessionAnswer> {
      const on = opening.get(input.cardId);
      if (on) return on;
      const p = start(input).catch((err): { error: string } => ({ error: err instanceof Error ? err.message : String(err) })).finally(() => opening.delete(input.cardId));
      opening.set(input.cardId, p);
      return p;
    },
  };
}
export type SessionOpener = ReturnType<typeof createSessionOpener>;
