/**
 * Claude tab → "기획 검토" runs: 기획서 → 검토(review.md) → 계획(plan.md).
 * The renderer owns the stage machine; files live in the main-process store.
 * A stage finishes when its Claude session stops (Stop hook) AND its output
 * file was written after the last prompt — then the user approves or sends
 * feedback, which goes straight into that session.
 */
import { growField, sends } from "./send-request.js";
import type { DesktopApi } from "../../electron/preload";
import type {
  PipelineRun,
  PipelineStage,
  PipelineStageKey,
} from "../../electron/pipelines";
import { icons } from "./icons.js";
import { t } from "./i18n.js";
import { askFsConfirm } from "./files-tree.js";

type Api = Pick<
  DesktopApi,
  | "listPipelines"
  | "createPipeline"
  | "savePipeline"
  | "deletePipeline"
  | "pipelineOutputInfo"
  | "exportPipelinePlan"
  | "pickPipelineSpec"
  | "pickDirectory"
  | "onClaudeHook"
  | "writeTerminal"
>;

export type PipelinePanelDeps = {
  api: Api;
  getActiveCwd: () => string | null;
  openClaude: (input: {
    cwd: string;
    title: string;
    sessionId?: string;
    initialPrompt: string;
    addDirs: string[];
  }) => Promise<{ cardId: string; sessionId: string } | null>;
  findClaudeTab: (cardId: string) => string | null;
  focusClaudeCard: (cardId: string) => void;
  openFile: (path: string, sourceCardId?: string) => Promise<void>;
  showToast: (
    message: string,
    kind?: "info" | "ok" | "error",
    opts?: { detail?: string; ms?: number }
  ) => void;
};

type Composer = { runId: string; mode: "revise" | "back" } | null;

function join(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, "")}/${name}`;
}

function stageOf(run: PipelineRun, key: PipelineStageKey): PipelineStage {
  return run.stages.find((s) => s.key === key)!;
}

/** First stage not yet approved; the last stage once everything is done. */
function currentStage(run: PipelineRun): PipelineStage {
  return run.stages.find((s) => s.status !== "approved") || run.stages[run.stages.length - 1]!;
}

function isDone(run: PipelineRun): boolean {
  return run.stages.every((s) => s.status === "approved");
}

export function createPipelinePanel(deps: PipelinePanelDeps) {
  const { api } = deps;
  const listEl = document.getElementById("pipeline-list");
  const newBtn = document.getElementById("btn-pipeline-new");

  let runs: PipelineRun[] = [];
  let expanded: string | null = null;
  let composer: Composer = null;
  const busy = new Set<string>();

  const outputPath = (run: PipelineRun, key: PipelineStageKey) =>
    join(run.dir, `${key}.md`);
  const sessionCwd = (run: PipelineRun) => run.cwd || run.dir;
  const stageTitle = (run: PipelineRun, key: PipelineStageKey) =>
    `${t(`pipeline.stage.${key}`)} · ${run.title}`;

  async function save(run: PipelineRun): Promise<void> {
    const saved = await api.savePipeline(run);
    runs = runs.map((r) => (r.id === saved.id ? saved : r));
  }

  async function load(): Promise<void> {
    try {
      runs = await api.listPipelines();
    } catch {
      runs = [];
    }
    render();
    for (const run of runs) void checkRunning(run);
  }

  // ── Stage actions ──

  async function startStage(run: PipelineRun, key: PipelineStageKey): Promise<void> {
    const st = stageOf(run, key);
    const instructions = join(run.dir, `${key}.instructions.md`);
    const opened = await deps.openClaude({
      cwd: sessionCwd(run),
      title: stageTitle(run, key),
      initialPrompt: t("pipeline.prompt.start", { path: instructions }),
      addDirs: [run.dir],
    });
    if (!opened) return;
    st.status = "running";
    st.cardId = opened.cardId;
    st.sessionId = opened.sessionId;
    st.promptAt = Date.now();
    await save(run);
    render();
  }

  /** Feedback into the stage's session; reopens (resumes) it if the card is gone. */
  async function sendToStage(
    run: PipelineRun,
    key: PipelineStageKey,
    message: string
  ): Promise<void> {
    const st = stageOf(run, key);
    const out = outputPath(run, key);
    const body = t("pipeline.prompt.revise", { text: message, path: out });
    const tabId = st.cardId ? deps.findClaudeTab(st.cardId) : null;
    if (tabId) {
      // Bracketed paste + Enter — same as Drift MCP send_to_session.
      api.writeTerminal(tabId, `\x1b[200~${body}\x1b[201~\r`);
      deps.focusClaudeCard(st.cardId!);
    } else {
      const opened = await deps.openClaude({
        cwd: sessionCwd(run),
        title: stageTitle(run, key),
        sessionId: st.sessionId,
        initialPrompt: body.replace(/\s*\n+\s*/g, " / "),
        addDirs: [run.dir],
      });
      if (!opened) return;
      st.cardId = opened.cardId;
      st.sessionId = opened.sessionId;
    }
    st.feedback.push({ at: Date.now(), text: message });
    st.status = "running";
    st.promptAt = Date.now();
    await save(run);
  }

  async function approve(run: PipelineRun): Promise<void> {
    const st = currentStage(run);
    if (st.status !== "awaiting") return;
    st.status = "approved";
    st.approvedAt = Date.now();
    await save(run);
    if (st.key === "review") {
      const plan = stageOf(run, "plan");
      const tabId = plan.cardId ? deps.findClaudeTab(plan.cardId) : null;
      if (tabId) {
        // Came back from 계획 → 검토: let the same plan session update itself.
        await sendToStage(run, "plan", t("pipeline.prompt.reviewUpdated"));
      } else {
        await startStage(run, "plan");
      }
    }
    render();
  }

  async function submitComposer(run: PipelineRun, text: string): Promise<void> {
    if (!composer) return;
    const mode = composer.mode;
    composer = null;
    if (mode === "back") {
      const review = stageOf(run, "review");
      review.status = "awaiting"; // sendToStage flips it to running
      stageOf(run, "plan").status = "pending";
      await sendToStage(run, "review", text);
    } else {
      await sendToStage(run, currentStage(run).key, text);
    }
    render();
  }

  async function exportPlan(run: PipelineRun): Promise<void> {
    const dest = await api.pickDirectory({
      title: t("pipeline.exportPick"),
      defaultPath: run.cwd ? join(run.cwd, "docs") : undefined,
    });
    if (!dest) return;
    const res = await api.exportPipelinePlan({ id: run.id, destDir: dest });
    if ("error" in res) {
      deps.showToast(t("pipeline.exportFail"), "error", { detail: res.error });
      return;
    }
    deps.showToast(t("pipeline.exported"), "ok", {
      detail:
        res.path +
        (res.masked ? ` · ${t("pipeline.masked", { n: String(res.masked) })}` : ""),
      ms: 6000,
    });
    runs = await api.listPipelines();
    render();
  }

  async function removeRun(run: PipelineRun): Promise<void> {
    const ok = await askFsConfirm({
      title: t("pipeline.deleteTitle"),
      body: run.title,
      okLabel: t("pipeline.delete"),
      cancelLabel: t("pipeline.cancel"),
      danger: true,
    });
    if (!ok) return;
    await api.deletePipeline(run.id);
    runs = runs.filter((r) => r.id !== run.id);
    if (expanded === run.id) expanded = null;
    render();
  }

  async function createFromPicker(): Promise<void> {
    const spec = await api.pickPipelineSpec();
    if (!spec) return;
    const res = await api.createPipeline({
      sourcePath: spec,
      cwd: deps.getActiveCwd(),
    });
    if ("error" in res) {
      deps.showToast(t("pipeline.createFail"), "error", { detail: res.error });
      return;
    }
    runs = [res.run, ...runs];
    expanded = res.run.id;
    render();
    await startStage(res.run, "review");
  }

  /** Stage finished? Output must exist and be newer than the last prompt. */
  async function checkRunning(run: PipelineRun): Promise<void> {
    const st = run.stages.find((s) => s.status === "running");
    if (!st || busy.has(run.id)) return;
    busy.add(run.id);
    try {
      const info = await api.pipelineOutputInfo({ id: run.id, key: st.key });
      if (!info.exists || (info.mtimeMs ?? 0) < (st.promptAt ?? 0) - 2000) return;
      st.status = "awaiting";
      await save(run);
      render();
      await deps.openFile(outputPath(run, st.key), st.cardId);
      deps.showToast(t(`pipeline.ready.${st.key}`), "ok", { detail: run.title });
    } finally {
      busy.delete(run.id);
    }
  }

  api.onClaudeHook((payload) => {
    if (payload.status !== "done") return;
    const run = runs.find((r) =>
      r.stages.some((s) => s.cardId === payload.cardId && s.status === "running")
    );
    if (run) void checkRunning(run);
  });
  // Edits made while Drift was in the background / a hook was missed.
  window.addEventListener("focus", () => {
    for (const run of runs) void checkRunning(run);
  });

  // ── Render ──

  function button(label: string, onClick: () => void, primary = false): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = primary ? "pl-btn pl-btn-primary" : "pl-btn";
    b.textContent = label;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  function renderBody(run: PipelineRun): HTMLElement {
    const body = document.createElement("div");
    body.className = "pl-body";
    const st = currentStage(run);

    if (composer?.runId === run.id) {
      const ta = document.createElement("textarea");
      ta.className = "pl-composer";
      ta.rows = 3;
      ta.placeholder = t(
        composer.mode === "back" ? "pipeline.backPlaceholder" : "pipeline.revisePlaceholder"
      );
      const row = document.createElement("div");
      row.className = "pl-actions";
      const send = button(t("pipeline.send"), () => {
        const text = ta.value.trim();
        if (text) void submitComposer(run, text);
      }, true);
      row.append(
        button(t("pipeline.cancel"), () => {
          composer = null;
          render();
        }),
        send
      );
      ta.addEventListener("input", () => growField(ta, 240));
      ta.addEventListener("keydown", (e) => {
        if (sends(e)) {
          e.preventDefault();
          if (!e.repeat) send.click();
        }
        if (e.key === "Escape") {
          composer = null;
          render();
        }
      });
      body.append(ta, row);
      requestAnimationFrame(() => ta.focus());
      return body;
    }

    const row = document.createElement("div");
    row.className = "pl-actions";
    const viewDoc = (key: PipelineStageKey) =>
      button(t("pipeline.viewDoc"), () => void deps.openFile(outputPath(run, key), stageOf(run, key).cardId));

    if (isDone(run)) {
      row.append(
        viewDoc("plan"),
        button(t(run.exported ? "pipeline.exportAgain" : "pipeline.export"), () => void exportPlan(run), true)
      );
    } else if (st.status === "pending") {
      row.append(button(t("pipeline.start"), () => void startStage(run, st.key), true));
    } else if (st.status === "running") {
      if (st.cardId) {
        row.append(button(t("pipeline.viewSession"), () => deps.focusClaudeCard(st.cardId!)));
      }
    } else if (st.status === "awaiting") {
      row.append(viewDoc(st.key));
      if (st.key === "plan") {
        row.append(button(t("pipeline.back"), () => {
          composer = { runId: run.id, mode: "back" };
          render();
        }));
      }
      row.append(
        button(t("pipeline.revise"), () => {
          composer = { runId: run.id, mode: "revise" };
          render();
        }),
        button(t("pipeline.approve"), () => void approve(run), true)
      );
    }
    body.append(row);
    return body;
  }

  function renderRun(run: PipelineRun): HTMLElement {
    const el = document.createElement("div");
    el.className = "pl-run";
    if (expanded === run.id) el.classList.add("is-open");

    const head = document.createElement("div");
    head.className = "pl-head";
    head.tabIndex = 0;
    head.setAttribute("role", "button");
    head.setAttribute("aria-expanded", expanded === run.id ? "true" : "false");
    head.title = run.sourcePath;

    const title = document.createElement("span");
    title.className = "pl-title";
    title.textContent = run.title;

    const steps = document.createElement("span");
    steps.className = "pl-steps";
    for (const s of run.stages) {
      const chip = document.createElement("span");
      chip.className = "pl-step";
      chip.dataset.status = s.status;
      chip.textContent = t(`pipeline.stage.${s.key}`);
      chip.title = t(`pipeline.status.${s.status}`);
      steps.append(chip);
    }

    const del = document.createElement("button");
    del.type = "button";
    del.className = "icon ghost pl-del";
    del.title = t("pipeline.delete");
    del.setAttribute("aria-label", t("pipeline.delete"));
    del.innerHTML = icons.close(12);
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      void removeRun(run);
    });

    head.append(title, steps, del);
    const toggle = () => {
      expanded = expanded === run.id ? null : run.id;
      if (composer?.runId !== expanded) composer = null;
      render();
    };
    head.addEventListener("click", toggle);
    head.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    });
    el.append(head);
    if (expanded === run.id) el.append(renderBody(run));
    return el;
  }

  function render(): void {
    if (!listEl) return;
    if (!runs.length) {
      listEl.replaceChildren();
      return;
    }
    listEl.replaceChildren(...runs.map(renderRun));
  }

  newBtn?.addEventListener("click", () => void createFromPicker());
  void load();

  return { refresh: load, start: createFromPicker };
}
