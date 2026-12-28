import path from "node:path";
import { realpathSync, statSync } from "node:fs";
import { cleanText, type QaReport, type Task } from "../../src/shared/task-core";
import { conditionsOf, type LinkedCase, type ReviewRound } from "../../src/shared/review-evidence";

export function conditionBrief(root: Task): string {
  const rows = conditionsOf(root);
  return rows.length ? "\n\nFor every applicable qa_report case include condition_ids from this list and evidence_files (exact paths also listed in evidence). Record what you observed in case evidence. Mark unchecked cases skipped.\n" +
    rows.map(c => c.id + " · " + c.text).join("\n") : "";
}

// Mirror parseQaReport's filtering so an empty name never shifts links onto another case.
export function linkCases(root: Task, report: QaReport, raw: unknown): void {
  if (!Array.isArray(raw)) return;
  const ids = conditionsOf(root).map(c => c.id);
  let index = 0;
  for (const item of raw.slice(0, 60)) {
    if (!cleanText(item?.name, 300)) continue;
    const c: LinkedCase | undefined = report.cases[index++];
    if (!c) break;
    if (Array.isArray(item.condition_ids)) c.conditionIds = ids.filter(id => item.condition_ids.includes(id));
    if (Array.isArray(item.evidence_files)) {
      c.files = report.evidence.filter(f => item.evidence_files.includes(f));
      if (item.evidence_files.some((f: unknown) => !c.files?.includes(String(f)))) c.result = "skipped";
    } else if (c.evidence && report.evidence.includes(c.evidence)) c.files = [c.evidence];
  }
}

// Same roots and search order as tasks/files.find. Never read arbitrary paths from a report.
export function missingEvidence(root: Task, round: ReviewRound, reviewer: (kind: string) => Task | undefined, dir: (id: string) => string): string[] {
  return Object.entries(round.results ?? {}).flatMap(([kind, result]) => {
    if (!result?.evidence?.length) return [];
    const t = reviewer(kind);
    if (!t) return result.evidence;
    const folder = dir(t.id);
    const bases = [path.dirname(folder), t.cwd, t.projectDir, ...(root.attachments ?? []).map(a => path.dirname(a.path)), ...(t.worktree ? [t.worktree.path] : [])];
    return result.evidence.filter(file => ![t.cwd, folder, t.projectDir].some(base => {
      try {
        const candidate = path.resolve(base, file);
        if (!bases.some(b => {
          const rel = path.relative(b, candidate);
          return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
        })) return false;
        const real = realpathSync(candidate);
        return bases.some(b => {
          try {
            const rel = path.relative(realpathSync(b), real);
            return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
          } catch { return false; }
        }) && statSync(real).isFile();
      } catch { return false; }
    }));
  });
}
