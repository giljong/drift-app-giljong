/**
 * Models a Gemini CLI card can be switched to. `gemini models list` gives the
 * current ones; these rows are used until it answers or when it fails
 * (ids checked with 0.74.1).
 */
export type GeminiModelOption = { id: string; label: string };

export const GEMINI_MODELS: readonly GeminiModelOption[] = [
  { id: "auto", label: "Auto" },
  { id: "gemini-3.1-pro-preview", label: "3.1 Pro" },
  { id: "gemini-3.8-flash", label: "3.8 Flash" },
  { id: "gemini-3.5-flash", label: "3.5 Flash" },
  { id: "gemini-3-flash-preview", label: "3 Flash" },
  { id: "gemini-3.1-flash-lite", label: "3.1 Flash-Lite" },
];

/** Any Gemini model id, listed or not: the CLI's list changes with its version. */
export function isGeminiModel(id: unknown): id is string {
  return typeof id === "string" && /^(?:auto|gemini-[a-z0-9][a-z0-9.-]*)$/.test(id);
}

/** `gemini-3.1-pro-preview` → `3.1 Pro`. */
export function geminiModelLabel(id: string | undefined): string | null {
  if (!isGeminiModel(id)) return null;
  const [version, ...rest] = id
    .replace(/^gemini-/, "")
    .replace(/-preview$/, "")
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  return rest.length ? `${version} ${rest.join("-")}` : version;
}

/**
 * Output of `gemini models list -o json`. The id can be an internal variant
 * (`gemini-3.1-pro-preview-customtools`); the name is then the public id.
 */
export function parseGeminiModels(stdout: string): GeminiModelOption[] {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout.slice(stdout.indexOf("[")));
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out: GeminiModelOption[] = [];
  for (const row of rows as Array<{ modelId?: unknown; name?: unknown } | null>) {
    const id = [row?.name, row?.modelId].find(isGeminiModel);
    const label = geminiModelLabel(id);
    if (id && label && !out.some((m) => m.id === id)) out.push({ id, label });
  }
  return out;
}
