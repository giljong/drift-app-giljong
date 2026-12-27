import type { CodexModel } from "../shared/codex-models.js";

/** Model list for Codex cards (main asks the installed `codex` and caches it). */
let models: CodexModel[] = [];

export function codexModels(): CodexModel[] {
  return models;
}

export async function refreshCodexModels(): Promise<CodexModel[]> {
  try {
    const next = await window.cursorTerm.getCodexModels();
    if (next.length) models = next;
  } catch {
    /* keep the list we have */
  }
  return models;
}
