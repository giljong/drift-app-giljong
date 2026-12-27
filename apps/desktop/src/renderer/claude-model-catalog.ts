/**
 * Claude model picker rows. Built from the installed `claude` CLI's `/model`
 * list (main process asks it via stream-json `initialize`); the hardcoded
 * rows below are only used until that answer arrives or if it fails.
 */

export type ClaudeModelOption = {
  /** Value passed to `/model`. */
  id: string;
  label: string;
  /** Substrings matched against statusline model id/label. */
  match: string[];
  /** Show “usage credits required” (Fable family). */
  credits?: boolean;
  /** `/effort` levels this model accepts; undefined = all. */
  effortLevels?: string[];
};

/** Shape of one model row from the CLI (mirrors electron/claude-models.ts). */
export type ClaudeCliModelRow = {
  value: string;
  resolvedModel?: string;
  displayName: string;
  description?: string;
  supportedEffortLevels?: string[];
};

const FALLBACK_PRIMARY: ClaudeModelOption[] = [
  { id: "opus", label: "Opus 5.5", match: ["opus 5.5", "opus-5-5", "claude-opus-5-5", "opus"] },
  { id: "sonnet", label: "Sonnet 5.5", match: ["sonnet 5.5", "sonnet-5-5", "claude-sonnet-5-5", "sonnet"] },
  { id: "fable", label: "Fable 5.2", match: ["fable 5.2", "fable-5-2", "claude-fable-5-2", "fable"], credits: true },
  { id: "haiku", label: "Haiku 5.5", match: ["haiku 5.5", "haiku-5-5", "claude-haiku-5-5", "haiku"] },
];

const OPUSPLAN: ClaudeModelOption = {
  id: "opusplan",
  label: "Opus plan",
  match: ["opusplan", "opus plan"],
};

const FALLBACK_MORE: ClaudeModelOption[] = [
  { id: "claude-fable-5-1", label: "Fable 5.1", match: ["fable 5.1", "fable-5-1", "claude-fable-5-1"], credits: true },
  { id: "claude-haiku-4-5", label: "Haiku 4.5", match: ["haiku 4.5", "haiku-4-5", "claude-haiku-4-5"] },
  { id: "claude-sonnet-5", label: "Sonnet 5", match: ["sonnet 5", "claude-sonnet-5"] },
  { id: "claude-opus-5", label: "Opus 5", match: ["opus 5", "claude-opus-5"] },
  { id: "claude-fable-5", label: "Fable 5", match: ["fable 5", "claude-fable-5"], credits: true },
  { id: "claude-opus-4-8", label: "Opus 4.8", match: ["opus 4.8", "opus-4-8", "claude-opus-4-8"] },
  { id: "claude-opus-4-7", label: "Opus 4.7", match: ["opus 4.7", "opus-4-7", "claude-opus-4-7"] },
  { id: "claude-opus-4-6", label: "Opus 4.6", match: ["opus 4.6", "opus-4-6", "claude-opus-4-6"] },
  { id: "claude-sonnet-4-6", label: "Sonnet 4.6", match: ["sonnet 4.6", "sonnet-4-6", "claude-sonnet-4-6"] },
  OPUSPLAN,
  { id: "default", label: "Default", match: ["default"] },
];

const FAMILIES = ["opus", "sonnet", "fable", "haiku"] as const;

function modelFamily(o: ClaudeModelOption): string | null {
  const hay = `${o.label} ${o.id}`.toLowerCase();
  return FAMILIES.find((f) => hay.includes(f)) ?? null;
}

/** `Opus 5.6` / `claude-opus-5-6` → [5, 6]; dated suffixes are ignored. */
function modelVersion(o: ClaudeModelOption): number[] {
  const fromLabel = o.label.match(/(\d+(?:\.\d+)*)/);
  if (fromLabel) return fromLabel[1].split(".").map(Number);
  const fromId = o.id.replace(/-\d{8}$/, "").match(/-(\d+(?:-\d+)*)$/);
  return fromId ? fromId[1].split("-").map(Number) : [];
}

function compareVersion(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * Turn the CLI's `/model` rows into picker rows: the newest model of each
 * family on top (a pinned id wins when it is newer than the family alias,
 * e.g. Opus 5.6 before `opus` moves to it), everything else under “More”.
 */
export function claudeModelOptionsFromCli(rows: ClaudeCliModelRow[]): {
  primary: ClaudeModelOption[];
  more: ClaudeModelOption[];
} | null {
  const opts: ClaudeModelOption[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const id = r.value?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = r.displayName?.trim() || id;
    const match = new Set<string>([id.toLowerCase()]);
    if (id !== "default") {
      match.add(label.toLowerCase());
      for (const name of [id, r.resolvedModel]) {
        if (!name) continue;
        const lower = name.toLowerCase();
        match.add(lower);
        match.add(lower.replace(/-\d{8}$/, ""));
      }
    }
    const fam = `${id} ${r.resolvedModel || ""}`.toLowerCase();
    opts.push({
      id,
      label,
      match: [...match],
      credits: fam.includes("fable") || undefined,
      effortLevels: r.supportedEffortLevels,
    });
  }
  if (!opts.length) return null;
  const isAlias = (o: ClaudeModelOption) => !o.id.startsWith("claude-");
  const pickable = opts.filter((o) => o.id !== "default" && o.id !== "opusplan");
  const newest = new Map<string, ClaudeModelOption>();
  for (const o of pickable) {
    const f = modelFamily(o);
    if (!f) continue;
    const cur = newest.get(f);
    const d = cur ? compareVersion(modelVersion(o), modelVersion(cur)) : 1;
    if (d > 0 || (d === 0 && isAlias(o) && !isAlias(cur!))) newest.set(f, o);
  }
  // Family order follows the CLI's list.
  let primary = pickable.filter((o) => {
    const f = modelFamily(o);
    return f ? newest.get(f) === o : isAlias(o);
  });
  if (!primary.length) primary = pickable.slice(0, 4);
  const rest = opts.filter((o) => !primary.includes(o));
  const def = rest.filter((o) => o.id === "default");
  const more = rest.filter((o) => o.id !== "default");
  // `/model opusplan` is a CLI alias the list doesn't advertise.
  if (!seen.has("opusplan") && seen.has("opus")) {
    more.push(OPUSPLAN);
  }
  more.push(...def);
  return { primary, more };
}

let primaryRows = FALLBACK_PRIMARY;
let moreRows = FALLBACK_MORE;
let lastRequest = 0;

export function claudeModelsPrimary(): ClaudeModelOption[] {
  return primaryRows;
}

export function claudeModelsMore(): ClaudeModelOption[] {
  return moreRows;
}

/** Main pushes a fresh list when a background CLI query finds a change. */
if (typeof window !== "undefined") {
  window.cursorTerm?.onClaudeModelsChanged?.((catalog) =>
    applyClaudeModelRows(catalog?.models)
  );
}

export function applyClaudeModelRows(rows: ClaudeCliModelRow[] | null | undefined): void {
  const built = rows ? claudeModelOptionsFromCli(rows) : null;
  if (!built) return;
  primaryRows = built.primary;
  moreRows = built.more;
}

/** Ask main for the CLI's list (cached there); cheap to call often. */
export async function refreshClaudeModelCatalog(): Promise<void> {
  if (Date.now() - lastRequest < 60_000) return;
  lastRequest = Date.now();
  try {
    const catalog = await window.cursorTerm.getClaudeModels();
    applyClaudeModelRows(catalog?.models);
  } catch {
    /* keep current rows */
  }
}

/** Display label for a `/model` value (e.g. `opus` → `Opus 5.5`). */
export function claudeModelLabel(id: string): string {
  const row = primaryRows.concat(moreRows).find((o) => o.id === id);
  return row?.label || id;
}

/** Row that best matches a statusline model id/label (longest needle wins). */
export function claudeModelOptionFor(
  modelId: string | undefined,
  modelLabel: string | undefined
): ClaudeModelOption | null {
  const hay = `${modelId || ""} ${modelLabel || ""}`.toLowerCase().replace(/_/g, "-");
  if (!hay.trim()) return null;
  const all = primaryRows.concat(moreRows);
  const best = all
    .flatMap((o) => o.match.map((m) => ({ o, m: m.toLowerCase() })))
    .sort((a, b) => b.m.length - a.m.length)
    .find((x) => hay.includes(x.m));
  return best?.o ?? null;
}
