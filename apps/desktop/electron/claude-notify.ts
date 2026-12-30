import { Notification, type BrowserWindow } from "electron";

type Status = "idle" | "running" | "waiting" | "done" | "error";
type Locale = "ko" | "en";

const BODY: Record<Locale, Record<"waiting" | "done" | "error", string>> = {
  ko: { waiting: "입력을 기다리고 있어요", done: "작업을 마쳤어요", error: "오류로 멈췄어요" },
  en: { waiting: "Waiting for your input", done: "Finished", error: "Stopped with an error" },
};

/** Claude's own Notification hook text ("Claude needs your permission to use Bash"). */
function hookMessage(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const m = (raw as Record<string, unknown>).message;
  return typeof m === "string" && m.trim() ? m.trim() : undefined;
}

/**
 * OS notification when a Claude card starts needing the user (finished, failed,
 * asking) while the Drift window is in the background. Clicking it brings the
 * window forward and focuses that card.
 */
const TASK_BODY = {
  ko: { done: "업무가 끝났습니다", answered: "답변이 도착했습니다", needsUser: "확인이 필요합니다", failed: "업무가 실패했습니다", handoff: "다른 AI가 이어서 작업합니다", origin: "원본 업무가 바뀌었습니다", unsent: "결과를 외부 서비스에 반영하지 못했습니다" },
  en: { done: "Task finished", answered: "The AI has answered", needsUser: "Needs your attention", failed: "Task failed", handoff: "Another AI took over", origin: "The original request changed", unsent: "The result could not be sent to the other service" },
} as const;

/** One notice per task outcome, instead of one per session turn. */
export function notifyTask(input: {
  win: BrowserWindow | null;
  locale: Locale;
  taskId: string;
  title: string;
  /** One that another computer sends may be of a version this one does not know. */
  kind: string;
  /** The computer that does it, when it is not this one. */
  host?: string;
}): void {
  const { win } = input;
  if (!Object.hasOwn(TASK_BODY.ko, input.kind)) return;
  if (!win || win.isDestroyed() || win.isFocused() || !Notification.isSupported()) return;
  const n = new Notification({
    title: input.title,
    body: TASK_BODY[input.locale][input.kind as keyof (typeof TASK_BODY)["ko"]],
    silent: input.kind === "done" || input.kind === "answered",
  });
  n.on("click", () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (input.host) win.webContents.send("hosts:event", { id: input.host, channel: "tasks:focus", payload: input.taskId });
    else win.webContents.send("tasks:focus", input.taskId);
  });
  n.show();
}

/** News from the team server. */
export function notifyTeam(input: { win: BrowserWindow | null; title: string; body: string; workspaceId: string; taskId: string | null }): void {
  const { win } = input;
  if (!win || win.isDestroyed() || win.isFocused() || !Notification.isSupported()) return;
  const n = new Notification({ title: input.title, body: input.body });
  n.on("click", () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send("team:focus", { workspaceId: input.workspaceId, taskId: input.taskId });
  });
  n.show();
}

export function notifyClaudeStatus(input: {
  win: BrowserWindow | null;
  locale: Locale;
  cardId: string;
  title: string;
  prev: Status | undefined;
  status: Status;
  raw?: unknown;
}): void {
  const { win, status } = input;
  if (status !== "waiting" && status !== "done" && status !== "error") return;
  if (input.prev === status) return;
  if (!win || win.isDestroyed() || win.isFocused()) return;
  if (!Notification.isSupported()) return;
  const body =
    (status === "waiting" ? hookMessage(input.raw) : undefined) ??
    BODY[input.locale][status];
  const n = new Notification({ title: input.title || "Claude", body, silent: status === "done" });
  n.on("click", () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send("claude:focus-card", input.cardId);
  });
  n.show();
}
