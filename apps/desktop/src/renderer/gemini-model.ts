import { GEMINI_MODELS, type GeminiModelOption } from "../shared/gemini-models.js";

/** Models for Gemini cards: what the installed CLI lists, or the built-in rows until then. */
let models: readonly GeminiModelOption[] = GEMINI_MODELS;

export function geminiModels(): readonly GeminiModelOption[] {
  return models;
}

export async function refreshGeminiModels(): Promise<void> {
  try {
    const next = await window.cursorTerm.getGeminiModels();
    if (next.length) models = next;
  } catch {
    /* keep the list we have */
  }
}
