import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { logLine } from "../../src/shared/support";

/**
 * What went wrong in the app itself, for a bug report. Never prompts, conversations or file
 * contents; it stays on this computer until the user attaches it to a report.
 */
const MAX = 256 * 1024;

export function createLog(dir: () => string) {
  const file = (): string => path.join(dir(), "app.log");
  return {
    dir,
    add(area: string, text: unknown): void {
      const what = text instanceof Error ? (text.stack ?? text.message) : String(text);
      try {
        mkdirSync(dir(), { recursive: true });
        if (existsSync(file()) && statSync(file()).size > MAX) renameSync(file(), `${file()}.1`);
        appendFileSync(file(), `${new Date().toISOString()} [${area}] ${logLine(what, os.homedir())}\n`, "utf8");
      } catch {
        // A full or read-only disk must not break what was being logged.
      }
    },
    /** The latest part, oldest line first. */
    tail(chars = 60_000): string {
      const read = (f: string): string => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
      return (read(`${file()}.1`) + read(file())).slice(-chars);
    },
  };
}
export type AppLog = ReturnType<typeof createLog>;
