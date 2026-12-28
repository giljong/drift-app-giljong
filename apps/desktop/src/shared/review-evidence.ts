import type { QaCase, QaRound, Task } from "./task-core";

export type ReviewRound = QaRound & {
  submission?: { reportAt: number; instructions: number; criteria: string[] };
  missingEvidence?: string[];
};
export type LinkedCase = QaCase & { conditionIds?: string[]; files?: string[] };
export const conditionsOf = (t: Task) => (t.doneCriteria ?? []).map((text, i) => ({ id: "C" + (i + 1), text }));

export function reviewEvidence(t: Task) {
  const r: ReviewRound | undefined = t.qa.at(-1);
  const s = r?.submission;
  const missing = r?.missingEvidence ?? [];
  const obsolete = Boolean(t.qaStale || r?.moved || r?.stopped || missing.length ||
    (r && (t.addenda.at(-1)?.at ?? 0) > r.startedAt) ||
    (s && (t.report?.at !== s.reportAt || t.addenda.length !== s.instructions ||
      JSON.stringify(s.criteria) !== JSON.stringify(t.doneCriteria))) ||
    (!s && r?.finishedAt && (t.report?.at ?? 0) > r.finishedAt) ||
    (r?.verdict && !r.finishedAt && t.status === "paused"));
  const current = !obsolete && !!r?.verdict && r.verdict !== "skipped" && r.verdict !== "error";
  const results = Object.entries(r?.results ?? {});
  const rows = conditionsOf(t).map(({ id, text }) => {
    const cases = results.flatMap(([kind, report]) => (report?.cases ?? []).flatMap((c: LinkedCase) =>
      c.conditionIds?.includes(id) ? [{ ...c, kind, reviewed: report?.verdict !== "error" && report?.adjusted !== "no_screen" }] : []));
    const status = !current ? "unverified" : cases.some(c => c.reviewed && c.result === "fail") ? "fail"
      : cases.length && cases.every(c => c.reviewed && c.result === "pass" && (c.evidence || c.files?.length)) ? "pass" : "unverified";
    return { id, text, status, cases };
  });
  const required = t.policy?.qa === "always" || t.mode === "careful";
  const independent = r?.verdict === "pass" && results.length > 0 &&
    [...(r.kinds ?? []), ...(r.carried ?? [])].every(k => r.results[k]?.verdict === "pass") &&
    results.every(([, v]) => v?.verdict === "pass" && !v.unverified?.length &&
      v.cases?.some(c => c.result === "pass") && !v.cases.some(c => c.result === "skipped"));
  const eligible = !obsolete && (!r || r.verdict === "pass" || r.verdict === "skipped") &&
    (!required || (independent && !t.report?.unverified?.length)) &&
    rows.every(row => row.status === "pass") && r?.verify?.status !== "failed" && r?.verify?.status !== "error" &&
    (t.addenda.at(-1)?.at ?? 0) <= (t.report?.at ?? 0);
  return { rows, missing, obsolete, eligible };
}

export function retryConditions(t: Task, ko: boolean): string {
  const pending = reviewEvidence(t).rows.filter(row => row.status === "unverified");
  return pending.length ? [ko ? "다음 미확인 조건만 다시 확인하고 근거를 남겨 주세요." : "Recheck only these unverified conditions and record the evidence.",
    ...pending.map(row => row.id + " · " + row.text)].join("\n") : "";
}
