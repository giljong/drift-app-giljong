/** Models of a Codex CLI card: the list `codex app-server` reports and the one its footer shows. */

export type CodexModel = {
  /** Value passed to `/model`. */
  id: string;
  label: string;
  /** Not offered in the menu, only used to name the current model. */
  hidden?: boolean;
  /** `--reasoning=` levels this model accepts. */
  efforts: string[];
  defaultEffort?: string;
};

export type CodexLiveModel = { id: string; label: string; effort?: string };

/** Ids and levels are typed into the card's terminal, so only plain names pass. */
const SAFE_ARG = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

/** Codex's footer writes `GPT-6 Luna` for the model it lists as `GPT-6-Luna`. */
function footerName(displayName: string): string {
  return displayName.replace(/^(gpt-[\d.]+)-/i, "$1 ").trim();
}

/** Rows of a `model/list` answer. */
export function parseCodexModels(result: unknown): CodexModel[] {
  const data = (result as { data?: unknown } | null | undefined)?.data;
  if (!Array.isArray(data)) return [];
  const out: CodexModel[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    const id = typeof m.model === "string" ? m.model : m.id;
    if (typeof id !== "string" || !SAFE_ARG.test(id)) continue;
    const efforts = Array.isArray(m.supportedReasoningEfforts)
      ? m.supportedReasoningEfforts
          .map((e) => (e as { reasoningEffort?: unknown } | null)?.reasoningEffort)
          .filter((e): e is string => typeof e === "string" && SAFE_ARG.test(e))
      : [];
    out.push({
      id,
      label: footerName(typeof m.displayName === "string" && m.displayName ? m.displayName : id),
      ...(m.hidden === true ? { hidden: true } : {}),
      efforts,
      ...(typeof m.defaultReasoningEffort === "string"
        ? { defaultEffort: m.defaultReasoningEffort }
        : {}),
    });
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[-\s]+/g, " ").trim();

/**
 * Current model from the card's screen: Codex keeps `GPT-6 Luna high · ~/folder`
 * under its prompt. Null while a dialog (approval, sign-in, folder trust) covers
 * it, so this also tells whether the prompt can take a command.
 */
export function detectCodexModel(
  screen: string,
  models: readonly CodexModel[]
): CodexLiveModel | null {
  const lines = screen.split("\n").filter((l) => l.trim()).slice(-3).reverse();
  for (const line of lines) {
    const cut = line.indexOf(" · ");
    if (cut < 0) continue;
    const words = norm(line.slice(0, cut)).split(" ");
    for (const m of models) {
      for (const name of [norm(m.label), norm(m.id)]) {
        const n = name.split(" ").length;
        if (words.slice(0, n).join(" ") !== name) continue;
        // What follows is the effort, then flags such as `fast`.
        const effort = words[n];
        if (effort && effort !== "default" && !m.efforts.includes(effort) && effort !== "fast") continue;
        return {
          id: m.id,
          label: m.label,
          effort: effort && m.efforts.includes(effort) ? effort : m.defaultEffort,
        };
      }
    }
  }
  return null;
}

/** `/model` line that switches this session only (Codex leaves config.toml alone). */
export function codexModelCommand(model: CodexModel, effort: string | undefined): string {
  const level = effort && model.efforts.includes(effort) ? effort : model.defaultEffort;
  return `/model ${model.id}${level && model.efforts.includes(level) ? ` --reasoning=${level}` : ""}`;
}
