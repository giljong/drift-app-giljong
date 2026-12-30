/** The file with all tasks: how it is opened, and what happens when it is damaged or of a later version. */
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import type { EngineState } from "./engine";

/**
 * Goes up only when an earlier version would misread the file. New optional fields do not need that.
 * 1: with the list of requests. Files without a number are from before it.
 */
export const STATE_FORMAT = 1;

export type OpenedState = { state: EngineState; /** Written by a later version: nothing may be started or saved. */ newer?: true };

/** The way back to the version before. Without it the tasks are as good as before, so a full disk is no reason to put them aside. */
function keepOld(file: string, to: string): void {
  try {
    copyFileSync(file, `${to}.part`);
    renameSync(`${to}.part`, to);
  } catch (err) {
    try { rmSync(`${to}.part`, { force: true }); } catch { /* a scanner may hold it */ }
    console.error("[tasks] no copy for the earlier version could be kept", err);
  }
}

export function openState(file: string): OpenedState {
  const empty = (): OpenedState => ({ state: { seq: 0, tasks: [] } });
  if (!existsSync(file)) return empty();
  try {
    const o = JSON.parse(readFileSync(file, "utf8")) as EngineState & { format?: unknown };
    const format = typeof o?.format === "number" ? o.format : 0;
    // Its tasks may mean something else by now, and what this version leaves out when it saves would be lost.
    if (format > STATE_FORMAT) return { ...empty(), newer: true };
    if (!Array.isArray(o.tasks) || typeof o.seq !== "number") throw new Error("unexpected shape");
    if (format < STATE_FORMAT) keepOld(file, `${file}.format-${format}`);
    return { state: o };
  } catch (err) {
    // Keep the unreadable file: starting empty must not erase the user's tasks.
    try {
      renameSync(file, `${file}.broken-${Date.now()}`);
    } catch {
      /* leave it */
    }
    console.error("[tasks] state could not be read", err);
    return empty();
  }
}

export const withFormat = (s: EngineState): EngineState & { format: number } => ({ format: STATE_FORMAT, ...s });
