import type { InstructionOptions } from "../shared/task-core.js";

/** User Timing only. No request identifiers, payloads or paths. */
export function sendTiming(kind: "create" | "instruct", start = performance.now()) {
  const mark = (phase: "ui" | "frame" | "ipc" | "reply") => {
    const name = `drift.send.${kind}.${phase}`;
    const end = performance.now();
    if (!Number.isFinite(start) || start < 0 || start > end) return;
    performance.clearMeasures(name);
    performance.measure(name, { start, end });
  };
  mark("ui");
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => mark("frame"));
  return mark;
}

/** Native submit fires after click. Retain its timestamp only for this activation. */
export function submitStart(form: HTMLFormElement): (event: SubmitEvent) => number {
  let clicked: number | undefined;
  form.addEventListener("click", event => {
    if (!(event.target as Element).closest?.('button[type="submit"]')) return;
    clicked = event.timeStamp;
    setTimeout(() => { clicked = undefined; }, 0);
  });
  return event => clicked ?? event.timeStamp;
}

/** Enter sends, Shift+Enter is a new line, and Enter that ends a syllable being composed is neither. */
export const sends = (e: Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing" | "keyCode">): boolean => e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

/** As high as its text, up to `max`; from there on it scrolls inside, and stays where it was scrolled to. */
export function growField(el: HTMLTextAreaElement, max: number): void {
  const at = el.scrollTop;
  el.style.height = "auto";
  const full = el.scrollHeight + 2;
  if (el.value) el.style.height = `${Math.min(full, max)}px`;
  el.style.overflowY = el.value && full > max ? "auto" : "hidden";
  // Written or pasted at the end: that is where the reading goes on.
  el.scrollTop = document.activeElement === el && el.selectionEnd === el.value.length ? el.scrollHeight : at;
}

/** The most a field may take of the panel it stands in, so that what is read above it stays readable. */
export const fieldRoom = (panel: HTMLElement, part: number, least: number, most: number): number => Math.max(least, Math.min(most, Math.round(panel.clientHeight * part)));

export function bindSend(form: HTMLFormElement, input: HTMLTextAreaElement, submit: (start: number) => void): void {
  const start = submitStart(form);
  let entered: number | undefined;
  input.addEventListener("keydown", (e) => {
    if (sends(e)) {
      e.preventDefault();
      if (!e.repeat && !input.readOnly) {
        entered = e.timeStamp;
        form.requestSubmit();
        entered = undefined;
      }
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit(entered ?? start(e));
  });
}

/** One pending draft per task. A lost reply leaves its identity available for retry. */
export class SendRequests {
  private readonly drafts = new Map<string, { text: string; files: string[]; id: string; busy: boolean; intent: string }>();

  busy(task: string): boolean {
    return !!this.drafts.get(task)?.busy;
  }

  begin(task: string, text: string, files: string[], options: InstructionOptions = { mode: "auto" }): string | undefined {
    const old = this.drafts.get(task);
    if (old?.busy || (!text && !files.length && options.mode !== "cancel" && options.mode !== "status")) return;
    const intent = JSON.stringify("id" in options ? [options.mode, options.id, options.revision] : [options.mode]);
    if (old && old.intent === intent && old.text === text && old.files.length === files.length && files.every((f, i) => old.files[i] === f)) {
      old.busy = true;
      return old.id;
    }
    const id = crypto.randomUUID();
    this.drafts.set(task, { text, files: [...files], id, busy: true, intent });
    return id;
  }

  finish(task: string, success: boolean): void {
    const draft = this.drafts.get(task);
    if (success) this.drafts.delete(task);
    else if (draft) draft.busy = false;
  }
}
