import type { BoardCard, ClaudeCard } from "./board-types.js";
import { t } from "./i18n.js";
import { openSubagentSheet, type SubagentSheetInput } from "./subagent-sheet.js";
import {
  activeSubagentCount,
  buildSubagentBrief,
  buildSubagentInitialPrompt,
  buildSubagentTitle,
  formatSubagentReturnMessage,
  subagentWorktreeBranch,
  type SubagentRoleId,
} from "../shared/subagent-core.js";

export type SubagentMetaPatch = Partial<
  Pick<
    ClaudeCard,
    | "agent"
    | "sourceCardId"
    | "parentCardId"
    | "childCardIds"
    | "subagentRole"
    | "subagentRoleLabel"
    | "subagentTask"
    | "subagentReturnedAt"
    | "subagentWorktree"
    | "subagentBranch"
    | "agentModel"
    | "verify"
  >
>;

export type SubagentFlowDeps = {
  findCard: (id: string) => BoardCard | undefined;
  childrenOf: (parentId: string) => ClaudeCard[];
  openClaude: (input: {
    cwd: string;
    title: string;
    initialPrompt?: string;
    addDirs?: string[];
    layout?: Partial<Pick<ClaudeCard, "x" | "y" | "w" | "h" | "minimized" | "z">>;
    meta?: SubagentMetaPatch;
  }) => Promise<ClaudeCard | null>;
  linkSubagent: (childId: string, parentId: string, opts?: { spawn?: boolean }) => void;
  freeSpotBeside: (parentId: string, w: number, h: number) => { x: number; y: number } | null;
  parentContext: (parentId: string) => Promise<{ ok: true; brief: string } | { error: string }>;
  addWorktree: (input: { repo: string; branch: string }) => Promise<{ path: string } | { error: string }>;
  removeWorktree?: (worktreePath: string) => Promise<{ ok: true } | { error: string }>;
  saveBrief: (
    parentId: string,
    brief: string
  ) => Promise<{ ok: true; path: string; dir: string } | { error: string }>;
  updateClaude: (cardId: string, patch: SubagentMetaPatch) => void;
  setMinimized: (cardId: string, minimized: boolean) => void;
  deliver: (cardId: string, text: string) => Promise<{ ok: true } | { error: string }>;
  childSummary: (
    childId: string
  ) => Promise<{ ok: true; summary: string; diffStat: string } | { error: string }>;
  pulseHandoff: (fromId: string, toId: string) => void;
  showToast: (message: string, kind?: "info" | "ok" | "error", opts?: { detail?: string; ms?: number }) => void;
};

export async function spawnSubagent(
  deps: SubagentFlowDeps,
  parentId: string,
  input: SubagentSheetInput
): Promise<{ ok: true; cardId: string } | { error: string }> {
  const parent = deps.findCard(parentId);
  if (!parent || parent.kind !== "claude") return { error: "parent_missing" };
  const instruction = input.instruction.trim();
  if (!instruction) return { error: "instruction_required" };
  const roleLabel = input.roleLabel.trim() || t("subagent.role.custom");

  let cwd = parent.cwd;
  let worktreeBranch: string | undefined;
  let createdWorktree: string | undefined;
  const cleanupWorktree = async () => {
    if (!createdWorktree || !deps.removeWorktree) return;
    try {
      await deps.removeWorktree(createdWorktree);
    } catch {
      /* best effort */
    }
  };
  if (input.useWorktree) {
    worktreeBranch = subagentWorktreeBranch(
      input.roleId,
      Date.now(),
      Math.random().toString(36).slice(2, 6)
    );
    const wt = await deps.addWorktree({ repo: parent.cwd, branch: worktreeBranch });
    if ("error" in wt) return { error: wt.error };
    cwd = wt.path;
    createdWorktree = wt.path;
  }

  let parentSummary = "";
  if (input.includeParentSummary) {
    const ctx = await deps.parentContext(parentId);
    if ("ok" in ctx) parentSummary = ctx.brief;
  }
  const brief = buildSubagentBrief({
    roleId: input.roleId,
    roleLabel,
    instruction,
    parentTitle: parent.title,
    parentCwd: parent.cwd,
    includeParentSummary: input.includeParentSummary,
    parentSummary,
    worktreeBranch,
    worktreePath: input.useWorktree ? cwd : undefined,
  });
  const saved = await deps.saveBrief(parentId, brief);
  if ("error" in saved) {
    await cleanupWorktree();
    return { error: saved.error };
  }

  const spot = deps.freeSpotBeside(parentId, parent.w, parent.h) ?? {
    x: parent.x + parent.w + 120,
    y: parent.y,
  };
  const meta: SubagentMetaPatch = {
    parentCardId: parentId,
    subagentRole: input.roleId,
    subagentRoleLabel: roleLabel,
    subagentTask: instruction,
    ...(worktreeBranch
      ? { subagentWorktree: cwd, subagentBranch: worktreeBranch }
      : {}),
  };
  const child = await deps.openClaude({
    cwd,
    title: buildSubagentTitle(
      roleLabel,
      parent.title,
      t("subagent.titleWord")
    ),
    initialPrompt: buildSubagentInitialPrompt({
      roleLabel,
      briefPath: saved.path,
    }),
    addDirs: [saved.dir],
    layout: { x: spot.x, y: spot.y },
    meta,
  });
  if (!child) {
    await cleanupWorktree();
    return { error: "open_failed" };
  }
  deps.updateClaude(child.id, meta);
  deps.linkSubagent(child.id, parentId, { spawn: true });
  return { ok: true, cardId: child.id };
}

/** "+ 서브" button → sheet → spawn. */
export function openSubagentSpawner(
  deps: SubagentFlowDeps,
  parentId: string
): void {
  const parent = deps.findCard(parentId);
  if (!parent || parent.kind !== "claude") return;
  const children = deps.childrenOf(parentId);
  openSubagentSheet({
    parentTitle: parent.title,
    activeCount: activeSubagentCount(children),
    summaryReady: deps.parentContext(parentId),
    onSubmit: async (input) => {
      const result = await spawnSubagent(deps, parentId, input);
      if ("ok" in result) {
        deps.showToast(t("subagent.spawned"), "ok");
      }
      return result;
    },
  });
}

/** Child card: "결과 부모로 보내기" → summary + optional git diff --stat into the parent prompt. */
export async function returnSubagentToParent(
  deps: SubagentFlowDeps,
  childId: string
): Promise<{ ok: true } | { error: string }> {
  const child = deps.findCard(childId);
  if (!child || child.kind !== "claude" || !child.parentCardId) {
    return { error: "not_subagent" };
  }
  const parent = deps.findCard(child.parentCardId);
  if (!parent || parent.kind !== "claude") {
    deps.showToast(t("subagent.returnFailed"), "error", { detail: "parent_missing" });
    return { error: "parent_missing" };
  }
  const res = await deps.childSummary(childId);
  if ("error" in res) {
    deps.showToast(
      res.error === "empty" ? t("subagent.returnEmpty") : t("subagent.returnFailed"),
      res.error === "empty" ? "info" : "error",
      { detail: res.error }
    );
    return { error: res.error };
  }
  const roleLabel =
    child.subagentRoleLabel ||
    (child.subagentRole ? t(`subagent.role.${child.subagentRole}`) : "subagent");
  const text = formatSubagentReturnMessage({
    roleLabel,
    title: child.title,
    summary: res.summary,
    diffStat: res.diffStat,
    worktreePath: child.subagentWorktree,
  });
  const delivered = await deps.deliver(parent.id, text);
  if ("error" in delivered) {
    deps.showToast(t("subagent.returnFailed"), "error", { detail: delivered.error });
    return delivered;
  }
  deps.updateClaude(childId, { subagentReturnedAt: Date.now() });
  deps.setMinimized(childId, true);
  deps.pulseHandoff(childId, parent.id);
  deps.showToast(t("subagent.returnSent"), "ok");
  return { ok: true };
}
