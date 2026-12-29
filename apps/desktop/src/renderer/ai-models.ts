/** Models an AI tool of this computer offers, as far as it said so. */
import { claudeModelsMore, claudeModelsPrimary, refreshClaudeModelCatalog } from "./claude-model-catalog.js";
import { codexModels, refreshCodexModels } from "./codex-model.js";
import { geminiModels, refreshGeminiModels } from "./gemini-model.js";

export const modelsOf = (agent: string): ReadonlyArray<{ id: string; label: string }> =>
  agent === "claude" ? [...claudeModelsPrimary(), ...claudeModelsMore()].filter((m) => m.id !== "default")
    : agent === "codex" ? codexModels().filter((m) => !m.hidden)
    : agent === "gemini" ? geminiModels() : [];

/** Asks the tools again. What is known stays when they do not answer. */
export const loadModels = async (): Promise<void> => void (await Promise.all([refreshClaudeModelCatalog(), refreshCodexModels(), refreshGeminiModels()]));
