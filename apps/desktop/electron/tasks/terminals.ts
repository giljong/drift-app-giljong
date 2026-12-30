/**
 * The terminals of task sessions where there is no window: what they write is kept for whoever looks, and what it says
 * about the state of the AI goes to the task service.
 */
import type { LocalPtyBackend } from "@drift/host-local";
import { cursorCloseReason } from "../cursor-cli";
import { scanOsc7 } from "../osc7";
import type { ClaudeAgentStatus, ClaudeSessionRecord } from "../claude-host";
import { codexAsks, codexState } from "./launch";
import type { TaskService } from "./service";
import type { OpenedSession } from "./sessions";

/** So much of the output is shown to somebody who comes later. */
const RECENT = 256 * 1024;

type Terminal = OpenedSession & { status: ClaudeAgentStatus; recent: string; /** Characters written so far: tells one who comes back what they have missed. */ at: number; osc: string; tail: string; off: () => void };
export type TerminalNews = { type: "opened" | "closed"; cardId: string; tabId: string } | { type: "data"; cardId: string; tabId: string; data: string; at: number };

export function createTerminals(deps: {
  service: () => Pick<TaskService, "signal" | "typed" | "agentOf"> | null;
  /** Ends the process with everything that runs in it. */
  end: (backend: LocalPtyBackend) => void;
  news?: (n: TerminalNews) => void;
}) {
  const byCard = new Map<string, Terminal>();

  function feed(t: Terminal, data: string): void {
    t.at += data.length;
    t.recent = (t.recent + data).slice(-RECENT);
    t.tail = (t.tail + data).slice(-8192);
    deps.news?.({ type: "data", cardId: t.cardId, tabId: t.tabId, data, at: t.at });
    if (byCard.get(t.cardId) !== t) return;
    const osc = scanOsc7(t.osc, data);
    t.osc = osc.rest;
    // The shell prompt is back: the CLI has exited. Nothing may be typed into it as a message any more (the shell would run it).
    if (osc.path) deps.service()?.signal(t.cardId, { type: "closed", reason: cursorCloseReason(t.tail) });
    if (data.includes("\x1b]7501;") && deps.service()?.agentOf(t.cardId) === "codex") {
      const state = codexState(data);
      if (state) deps.service()?.signal(t.cardId, state === "attention" ? { type: state, text: codexAsks(data) } : { type: state });
    }
  }
  function drop(cardId: string): Terminal | undefined {
    const t = byCard.get(cardId);
    if (!t) return;
    byCard.delete(cardId);
    t.off();
    deps.end(t.backend);
    deps.news?.({ type: "closed", cardId, tabId: t.tabId });
    return t;
  }

  return {
    adopt(s: OpenedSession): void {
      // One session per card: the one before it ends, and says nothing about the task any more.
      drop(s.cardId);
      const t: Terminal = { ...s, status: "idle", recent: "", at: 0, osc: "", tail: "", off: () => undefined };
      byCard.set(s.cardId, t);
      const offData = s.backend.onData((d) => feed(t, d));
      const offExit = s.backend.onExit(({ exitCode }) => {
        feed(t, `\r\n\x1b[90m[session ended: exit ${exitCode}]\x1b[0m\r\n`);
        if (byCard.get(t.cardId) === t) deps.service()?.signal(t.cardId, { type: "closed", reason: cursorCloseReason(t.tail) });
      });
      t.off = () => { offData(); offExit(); };
      deps.news?.({ type: "opened", cardId: s.cardId, tabId: s.tabId });
    },
    /** What the task service types itself. */
    write(cardId: string, data: string): boolean {
      const t = byCard.get(cardId);
      t?.backend.write(data);
      return Boolean(t);
    },
    /** What a person types: the task service has to know of those keys. */
    type(cardId: string, data: string): boolean {
      const t = byCard.get(cardId);
      if (!t) return false;
      t.backend.write(data);
      deps.service()?.typed(cardId, data, true);
      return true;
    },
    resize(cardId: string, cols: number, rows: number): void {
      const t = byCard.get(cardId);
      const [c, r] = [Math.max(2, Math.floor(cols)), Math.max(1, Math.floor(rows))];
      if (!t || !Number.isFinite(c + r) || (t.cols === c && t.rows === r)) return;
      [t.cols, t.rows] = [c, r];
      t.backend.resize(c, r);
    },
    close: (cardId: string): void => {
      if (drop(cardId)) deps.service()?.signal(cardId, { type: "closed" });
    },
    /** `after`: how much of it the asker has already. */
    recent(cardId: string, after = 0): { tabId: string; data: string; at: number; cols: number; rows: number } | null {
      const t = byCard.get(cardId);
      return t ? { tabId: t.tabId, data: after > 0 && after <= t.at ? t.recent.slice(Math.max(0, t.recent.length - (t.at - after))) : t.recent, at: t.at, cols: t.cols, rows: t.rows } : null;
    },
    pid: (cardId: string): number => byCard.get(cardId)?.backend.pid ?? 0,
    status(cardId: string, status: ClaudeAgentStatus): void {
      const t = byCard.get(cardId);
      if (t) t.status = status;
    },
    list: (): ClaudeSessionRecord[] => [...byCard.values()].map(({ cardId, tabId, title, cwd, sessionId, status }) => ({ cardId, tabId, title, cwd, sessionId, status })),
    dispose(): void {
      for (const id of [...byCard.keys()]) drop(id);
    },
  };
}
export type Terminals = ReturnType<typeof createTerminals>;
