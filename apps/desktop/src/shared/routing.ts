/**
 * Which AI takes a piece of work, decided by plain rules. No AI session is started to choose one,
 * and a profile or account the user named always wins over this.
 */
import { accountKey, accountUse, isQaRole, speaksAcp, type AccountState, type AgentProfile, type TaskRole } from "./task-core";
import type { WorkKind } from "./work-kind";

export type Strength = "fast" | "balanced" | "strong";
export const STRENGTHS: readonly Strength[] = ["fast", "balanced", "strong"];

export type RouteNeed = {
  role: TaskRole;
  kind: WorkKind;
  text: string;
  /** Files the work is about, for size and for pictures. */
  files?: string[];
  attachments?: string[];
  /** Who made what is being reviewed. */
  author?: AgentProfile;
};

export type RouteFacts = {
  usable: (p: AgentProfile) => boolean;
  /** Costs money per call: used on its own only when the user allowed it. */
  paid: (p: AgentProfile) => boolean;
  /** undefined: not known. */
  images: (p: AgentProfile) => boolean | undefined;
  accounts: Record<string, AccountState>;
  /** Sessions at work right now, by account. */
  busy: Record<string, number>;
  /** How this project's earlier tasks went, newest first. */
  history: Array<{ profileId: string; kind: WorkKind; ok: boolean }>;
  now: number;
};

export type RouteReason = "light" | "normal" | "hard" | "images" | "left" | "idle" | "history" | "second_opinion" | "only";

const LIGHT_RE = /오타|맞춤법|문구|번역|요약|이름\s*(만\s*)?(변경|바꿔)|색(상|깔)?\s*(만\s*)?(변경|바꿔)|주석|\btypo|\brename\b|\btranslate\b|\bsummari[sz]e\b|\bwording\b/i;
const HARD_RE = /설계|아키텍처|구조\s*(개선|변경)|마이그레이션|리팩터|리팩토|보안|동시성|성능|전략|타당성|비교\s*분석|architect|migrat|refactor|securit|concurren|performance|strategy|trade-?off/i;
const PICTURE_RE = /\.(png|jpe?g|gif|webp|bmp|heic)$/i;

export function weightOf(need: RouteNeed): "light" | "normal" | "hard" {
  const size = need.text.length + 150 * ((need.files?.length ?? 0) + (need.attachments?.length ?? 0));
  if (HARD_RE.test(need.text) || size > 1500) return "hard";
  // A review that misses something costs more than a stronger model.
  if (need.role === "review" || isQaRole(need.role)) return "normal";
  return LIGHT_RE.test(need.text) && size < 400 ? "light" : size < 80 && need.role !== "lead" ? "light" : "normal";
}

/** What the user said, else what the model's name says, else the middle. */
export function strengthOf(p: Pick<AgentProfile, "strength" | "model">): Strength {
  if (p.strength) return p.strength;
  const m = (p.model ?? "").toLowerCase();
  if (/haiku|mini|nano|flash|lite|small|spark/.test(m)) return "fast";
  if (/opus|fable|\bpro\b|-pro|max|large/.test(m)) return "strong";
  return "balanced";
}

/** An ACP agent may run on an API key that costs money at every call, and nothing here can tell: only when the user says so. */
export const mayAutoUse = (p: AgentProfile, paid: boolean): boolean => p.auto ?? !(paid || speaksAcp(p.agent));

export function chooseProfile(profiles: AgentProfile[], need: RouteNeed, f: RouteFacts): { profile: AgentProfile; why: RouteReason[] } | null {
  const pictures = need.role === "qa-ui" || [...(need.attachments ?? []), ...(need.files ?? [])].some((x) => PICTURE_RE.test(x));
  const weight = weightOf(need);
  const wanted = { light: 0, normal: 1, hard: 2 }[weight];
  const open = profiles.filter(
    (p) => f.usable(p) && mayAutoUse(p, f.paid(p)) && !(pictures && f.images(p) === false) && accountUse(f.accounts[accountKey(p)], f.now).state !== "out"
  );
  if (!open.length) return null;
  const scored = open.map((p, i) => {
    const use = accountUse(f.accounts[accountKey(p)], f.now);
    const gap = STRENGTHS.indexOf(strengthOf(p)) - wanted;
    const past = f.history.filter((h) => h.profileId === p.id && h.kind === need.kind).slice(0, 5);
    const record = past.reduce((n, h) => n + (h.ok ? 1 : -2), 0);
    const other = need.author && accountKey(need.author).split("|")[0] !== accountKey(p).split("|")[0];
    const score =
      // Too weak is worse than too strong.
      (gap < 0 ? gap * 14 : gap * -7) +
      (use.state === "low" ? -20 : use.left === undefined ? 0 : (use.left - 50) / 10) -
      6 * (f.busy[accountKey(p)] ?? 0) +
      Math.max(-6, Math.min(4, record)) +
      (other ? 9 : 0) -
      (f.paid(p) ? 5 : 0) -
      i * 0.5;
    const why: RouteReason[] = [weight];
    if (pictures) why.push("images");
    if (other) why.push("second_opinion");
    if (use.left !== undefined && use.left >= 50) why.push("left");
    if (record > 0) why.push("history");
    return { p, score, why };
  });
  const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
  return { profile: best.p, why: open.length === 1 ? ["only"] : best.why };
}
