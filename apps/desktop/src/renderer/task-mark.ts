/** The shape of a task's state. Colour alone is not read by everybody, and says too little in a list. */
import { esc, type Mark, type Tone } from "./tasks-format.js";

const line = (d: string): string => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
const SHAPES: Record<Mark, string> = {
  need: `<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M8 4.4v4.2M8 11.4v.1" fill="none" stroke="var(--chrome)" stroke-width="1.9" stroke-linecap="round"/>`,
  fail: line("M4 4l8 8M12 4l-8 8"),
  again: line("M13 8a5 5 0 1 1-1.5-3.6M13 2.2v2.9h-2.9"),
  live: `<circle cx="8" cy="8" r="3.6" fill="currentColor"/>`,
  paused: line("M5.6 4v8M10.4 4v8"),
  wait: `<circle cx="8" cy="8" r="4.2" fill="none" stroke="currentColor" stroke-width="1.6"/>`,
  done: line("M3.4 8.4l3 3 6.2-6.6"),
  off: line("M4.4 8h7.2"),
};

export const markHtml = (mark: Mark, tone: Tone, label = ""): string =>
  `<i class="tk-mark tk-tone-${tone} is-${mark}"${label ? ` role="img" aria-label="${esc(label)}"` : ` aria-hidden="true"`}><svg viewBox="0 0 16 16" width="16" height="16">${SHAPES[mark]}</svg></i>`;
