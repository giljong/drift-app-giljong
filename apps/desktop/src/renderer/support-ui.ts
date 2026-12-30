/** First-run guide, and Settings › Help & feedback (state of this PC, outside connections, reports). */
import type { SupportBridge, TasksBridge, TeamBridge } from "../../electron/preload";
import type { FeedbackView, SupportState } from "../../electron/support/service";
import type { TasksState } from "../../electron/tasks/service";
import type { TeamView } from "../../electron/team/service";
import { cliAdviceFor, EXTERNAL, FEEDBACK_KINDS, FEEDBACK_STATES, feedbackText, INSTALL_PAGE, LOGIN_COMMAND, type AiTool, type FeedbackKind, type FeedbackState, type Health, type KnownAgent } from "../shared/support.js";
import { AUTO_PROFILE, canRunProfile, type AgentProfile, type TaskAgent, type TaskSettings } from "../shared/task-core.js";
import { askFsConfirm } from "./files-tree.js";
import { getLocale, t } from "./i18n.js";
import { icons } from "./icons.js";
import { agentName, clockTime, esc, shortPath } from "./tasks-format.js";
import type { TaskSeed } from "./tasks-ui.js";
import { showToast } from "./toast.js";

function issueText(tool: Pick<AiTool, "issue" | "exitCode"> & { installed?: boolean }): string {
  if (!tool.issue) return "";
  const ko = getLocale() === "ko";
  const stage = tool.installed ? (ko ? "계정 상태를 확인하지 못했습니다. " : "Account check failed. ") : "";
  return stage + cliAdviceFor(tool.issue, ko) + (tool.exitCode ? ` (${ko ? "종료 코드" : "exit"} ${tool.exitCode})` : "");
}

export type SupportDeps = {
  api: SupportBridge;
  tasks: TasksBridge;
  team: TeamBridge;
  openExternal: (url: string) => void;
  /** Opens a terminal and types the command there. */
  runInTerminal: (command: string) => Promise<void>;
  pickFolder: () => Promise<string | null>;
  compose: (seed: TaskSeed) => void;
  showTeam: (at?: { workspaceId: string; taskId: string }) => void;
  openAiSettings: () => void;
  /** Name of the screen behind the settings. */
  screenName: () => string;
  /** Hides the settings while `fn` runs, so that the picture shows the screen it is about. */
  behindSettings: <T>(fn: () => Promise<T>) => Promise<T>;
  closeSettings: () => void;
  openHelp: () => void;
};

export type SupportUi = { showHelp: () => void; openGuide: () => void; relabel: () => void };

const pill = (tone: string, text: string): string => `<span class="tk-pill tk-${tone}">${esc(text)}</span>`;

export const toolRow = (x: AiTool): string => {
  const state = x.installed ? x.login : x.blocked ? "blocked" : "missing";
  const successor = x.successor ? (getLocale() === "ko"
    ? "Grok CLI 감지 · 별도 ACP 설정이 필요합니다. Cursor 계정과 세션은 이전되지 않습니다."
    : "Grok CLI found. Configure ACP separately. Cursor accounts and sessions are not transferred.") : "";
  const at = x.path && (x.own || state === "blocked") ? shortPath(x.path, 2) : "";
  const refresh = Boolean(x.issue) || (x.agent === "claude" && x.login === "unknown");
  return `<li><div class="sp-row">
    <b>${esc(agentName(x.agent))}</b><small title="${esc(x.path ?? "")}">${esc([x.version, at].filter(Boolean).join(" · "))}</small>
    ${x.issue ? "" : pill(state === "in" ? "ok" : state === "out" || state === "blocked" ? "need" : "rest", t(`ai.state.${state}`))}
    ${successor ? `<small>${esc(successor)} ${esc(x.successor?.version ?? "")}</small>` : ""}
    ${!x.installed ? `<button type="button" class="ghost tk-btn" data-install="${x.agent}">${esc(t("ai.install"))}</button>${x.own ? "" : `<button type="button" class="ghost tk-btn" data-tool-path="${x.agent}" title="${esc(t("ai.path.hint"))}">${esc(t("ai.path"))}</button>`}` : x.login === "in" ? "" : `<button type="button" class="ghost tk-btn" ${refresh ? "data-tool-refresh" : `data-login="${x.agent}"`}>${esc(t(refresh ? "task.account.refresh" : "ai.login"))}</button>`}
    ${x.own ? `<button type="button" class="ghost tk-btn" data-tool-auto="${x.agent}" title="${esc(t("ai.path.auto.hint"))}">${esc(t("ai.path.auto"))}</button>` : ""}
  </div>${x.issue ? `<p class="sp-tool-issue" role="status">${esc(issueText(x))}</p>` : ""}</li>`;
};

export function mountSupport(helpHost: HTMLElement, deps: SupportDeps): SupportUi {
  let tools: AiTool[] | null = null;
  // API accounts require the runtime, not a separate subscription login.
  document.addEventListener("drift:runtime", e => {
    const host = e.target;
    const agent = (e as CustomEvent).detail as KnownAgent;
    if (!(host instanceof HTMLElement) || !host.matches("[data-runtime-status]") ||
        !["opencode", "claude", "codex"].includes(agent) || host.dataset.agent === agent) return;
    host.dataset.agent = agent;
    let request = 0;
    const refresh = async (again = false, choose = false) => {
      const seq = ++request;
      host.textContent = t("ai.checking");
      const current = () => host.isConnected && host.dataset.agent === agent && request === seq;
      try {
        const selection = choose ? await deps.api.setTool(agent) : undefined;
        const list = selection?.tools ?? await deps.api.tools(again);
        if (!current()) return;
        const tool = list.find(x => x.agent === agent);
        const ko = getLocale() === "ko";
        const status = tool?.issue ? issueText(tool) : tool?.installed ? (ko ? "버전 확인됨" : "Version checked") : t(tool?.blocked ? "ai.state.blocked" : "ai.state.missing");
        const selectionError = selection?.error ? (issueText(selection) || t("ai.path.bad.detail")) : "";
        const guide = agent === "opencode" && !tool?.installed ? (ko
          ? "모델 목록과 API 연결은 지금 확인할 수 있습니다. 이 경로로 업무를 실행하려면 OpenCode를 설치한 뒤 다시 확인하세요. Claude Code와 Codex는 필요 없습니다."
          : "You can check the API and browse models now. Install OpenCode and check again to run tasks here. Claude Code and Codex are optional.") : "";
        host.innerHTML = `<div class="tk-actions"><small role="status">${esc([agentName(agent), tool?.version, status].filter(Boolean).join(" · "))}</small>
          ${tool?.installed ? "" : `<button type="button" class="ghost tk-btn" data-runtime-install>${esc(t("ai.install"))}</button>`}
          <button type="button" class="ghost tk-btn" data-runtime-refresh>${esc(t("ai.check"))}</button>
          <details><summary>${ko ? "고급" : "Advanced"}</summary><button type="button" class="ghost tk-btn" data-runtime-path>${esc(t("ai.path"))}</button></details></div>
          ${selectionError ? `<p class="sp-tool-issue" role="alert">${esc(ko ? "선택한 파일을 적용하지 못했습니다. " : "Selected file was not applied. ")}${esc(selectionError)}</p>` : ""}
          ${guide ? `<p class="tk-hint">${esc(guide)}</p>` : ""}`;
      } catch { if (current()) host.textContent = t("ai.path.bad"); }
    };
    host.onclick = event => {
      const button = (event.target as HTMLElement).closest("button");
      if (button?.hasAttribute("data-runtime-install")) {
        window.addEventListener("focus", () => { if (host.isConnected && host.dataset.agent === agent) void refresh(true); }, { once: true });
        deps.openExternal(INSTALL_PAGE[agent]);
      } else if (button?.hasAttribute("data-runtime-refresh")) void refresh(true);
      else if (button?.hasAttribute("data-runtime-path")) void refresh(true, true);
    };
    void refresh();
  });
  deps.api.onKeyStore((s) => {
    const mac = /Mac/i.test(navigator.platform);
    if (s === "waiting" && mac) showToast(t("keys.waiting"), "info", { detail: t("keys.waiting.sub"), ms: 45_000 });
    if (s === "refused") showToast(t("keys.refused"), "error", { detail: t(mac ? "keys.refused.mac" : "keys.refused.sub"), ms: 15_000 });
  });

  const toolList = (): string =>
    tools ? `<ul class="sp-list">${tools.map(toolRow).join("")}</ul>${tools.some((x) => !x.detected && !x.installed && !x.blocked) ? `<p class="tk-hint">${esc(t(/Win/i.test(navigator.platform) ? "ai.missing.hint.win" : "ai.missing.hint"))}</p>` : ""}` : `<p class="tk-hint">${esc(t("ai.checking"))}</p>`;

  /** Buttons of the tool rows, wherever they are shown. */
  function toolClick(e: Event, close: () => void, back: () => void): boolean {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-install],[data-tool-refresh],[data-login],[data-tool-path],[data-tool-auto]");
    if (!b) return false;
    if (b.hasAttribute("data-tool-refresh")) { void loadTools(); return true; }
    const own = b.dataset.toolPath ?? b.dataset.toolAuto;
    if (own) void deps.api.setTool(own as TaskAgent, Boolean(b.dataset.toolAuto)).then((r) => {
      if (r.error) showToast(r.issue ? (getLocale() === "ko" ? "선택한 CLI 실행 실패" : "Selected CLI failed to start") : t("ai.path.bad"),
        "error", { detail: issueText(r) || t("ai.path.bad.detail"), ms: 15000 });
      tools = r.tools;
      paintGuide();
      paintHelp();
    });
    else if (b.dataset.install) deps.openExternal(INSTALL_PAGE[b.dataset.install as KnownAgent]);
    else {
      close();
      const agent = b.dataset.login as KnownAgent;
      if (agent === "claude" || agent === "codex") void loginHere(agent, back);
      else void deps.runInTerminal(LOGIN_COMMAND[agent]).then(() => waitForLogin(agent, back));
    }
    return true;
  }

  /** Stays until the user is signed in or goes back: a sign-in can also be given up. */
  let waiting: HTMLElement | null = null;
  // Use the detected binary, including a Windows executable chosen outside PATH.
  async function loginHere(agent: "claude" | "codex", back: () => void) {
    if (waiting) return;
    const el = (waiting = document.createElement("div"));
    el.className = "sp-signin";
    el.setAttribute("role", "status");
    el.innerHTML = `<b>${esc(t("ai.login.of", { name: agentName(agent) }))}</b><p>${esc(t("task.account.wait"))}</p>
      <button type="button" class="ghost tk-btn">${esc(t("task.account.cancel"))}</button>`;
    document.body.append(el);
    const cancel = el.querySelector("button")!;
    cancel.focus();
    cancel.onclick = () => {
      cancel.disabled = true;
      void deps.tasks.aiAccount({ action: "cancel" }).catch(() => undefined);
    };
    const result = await deps.tasks.aiAccount({ action: "login", agent }).catch(() => ({ state: "failed" }));
    if (waiting !== el) return;
    el.remove();
    waiting = null;
    if (result.state === "in") showToast(t("ai.login.done", { name: agentName(agent) }), "ok");
    else if (result.state !== "cancelled") showToast(t("task.account." + (result.state === "busy" || result.state === "unknown" ? result.state : "failed")), "error");
    back();
    if (!guideEl) void loadTools();
  }
  function waitForLogin(agent: TaskAgent, back: () => void): void {
    waiting?.remove();
    const el = (waiting = document.createElement("div"));
    el.className = "sp-signin";
    el.setAttribute("role", "status");
    const paint = (text: string): void => {
      el.innerHTML = `<b>${esc(t("ai.login.of", { name: agentName(agent) }))}</b><p>${esc(t(text))}</p><button type="button" class="ghost tk-btn">${esc(t(agent === "opencode" ? "ai.login.done.back" : "ai.login.back"))}</button>`;
    };
    const end = (): void => { el.remove(); if (waiting === el) waiting = null; back(); };
    // Its state cannot be asked for: no waiting for an answer that never comes, and no claim about it.
    const asks = agent !== "opencode";
    paint(asks ? "ai.login.opened" : "ai.login.unknown");
    el.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest("button")) end(); });
    document.body.append(el);
    const until = Date.now() + 10 * 60_000;
    const look = async (): Promise<void> => {
      if (waiting !== el) return;
      if (await deps.api.signedIn(agent).catch(() => false)) {
        if (waiting !== el) return;
        showToast(t("ai.login.done", { name: agentName(agent) }), "ok");
        return end();
      }
      if (Date.now() < until) window.setTimeout(() => void look(), 4000);
      else paint("ai.login.late");
    };
    if (asks) window.setTimeout(() => void look(), 4000);
  }

  // ── guide ─────────────────────────────────────────────────────────────

  const STEPS = ["use", "ai", "work", "first"] as const;
  let guideEl: HTMLElement | null = null;
  const g = { step: 0, team: false, cwd: "", settings: null as TaskSettings | null, state: null as SupportState | null, folder: "", busy: false, has: null as Pick<TasksState, "agents" | "missing"> | null };

  /** The same answer as in every other list to choose from. */
  const canRun = (p: AgentProfile): boolean => !g.has || canRunProfile(p, g.has);

  /** A first task given to an AI that cannot start it would be a bad beginning. */
  async function preferReady(): Promise<void> {
    const s = g.settings;
    const now = s?.profiles.find((p) => p.id === s.defaultProfileId);
    // What the tools here say is only about one that runs here, as the tool itself.
    const tool = now && !now.connection && !now.configDir && !now.command && now.runtime.kind === "local" ? tools?.find((x) => x.agent === now.agent) : undefined;
    if (!tool || (tool.installed && tool.login !== "out")) return;
    const ready = s!.profiles.find((p) => canRun(p) && !p.connection && !p.configDir && tools!.some((x) => x.agent === p.agent && x.installed && x.login === "in"));
    if (ready) await saveSettings((k) => ({ ...k, defaultProfileId: ready.id }));
  }

  async function loadTools(): Promise<void> {
    tools = null;
    paintGuide();
    paintHelp();
    tools = await deps.api.tools(true);
    if (guideEl) {
      // Installed meanwhile, it can be chosen now.
      g.has = await deps.tasks.state();
      await preferReady();
    }
    paintGuide();
    paintHelp();
  }

  function guideBody(): string {
    const pick = (on: boolean, act: string, title: string, sub: string): string =>
      `<button type="button" class="sp-pick${on ? " on" : ""}" role="radio" aria-checked="${on}" data-do="${act}"><b>${esc(title)}</b><small>${esc(sub)}</small></button>`;
    switch (STEPS[g.step]) {
      case "use":
        return `<h3>${esc(t("guide.use"))}</h3>
          <div class="sp-picks" role="radiogroup">${pick(!g.team, "alone", t("guide.alone"), t("guide.alone.sub"))}${pick(g.team, "team", t("guide.team"), t("guide.team.sub"))}</div>
          ${g.state?.canImport ? `<div class="sp-note"><b>${esc(t("guide.import"))}</b><p>${esc(t("guide.import.sub"))}</p><button type="button" class="ghost tk-btn" data-do="import"${g.busy ? " disabled" : ""}>${esc(t("guide.import.do"))}</button></div>` : ""}`;
      case "ai": {
        const s = g.settings;
        return `<h3>${esc(t("guide.ai"))}</h3><p class="tk-hint">${esc(t("guide.ai.sub"))}</p>
          ${toolList()}
          <div class="sp-actions"><button type="button" class="ghost tk-btn" data-do="check"${tools ? "" : " disabled"}>${icons.refresh(12)} ${esc(t("ai.check"))}</button><button type="button" class="ghost tk-btn" data-do="key">${esc(t("guide.ai.key"))}</button></div>
          ${s ? `<label class="tk-field"><span>${esc(t("guide.ai.default"))}</span><select data-default>${[[AUTO_PROFILE, t("task.set.autoPick")], ...s.profiles.filter((p) => p.id === s.defaultProfileId || canRun(p)).map((p) => [p.id, p.label])].map(([v, l]) => `<option value="${esc(v!)}"${v === s.defaultProfileId ? " selected" : ""}>${esc(l!)}</option>`).join("")}</select></label>` : ""}`;
      }
      case "work":
        return `<h3>${esc(t("guide.work"))}</h3>
          <div class="sp-picks" role="radiogroup">${pick(!g.cwd, "new-folder", t("guide.work.new"), t("guide.work.new.sub", { path: g.folder }))}${pick(Boolean(g.cwd), "pick-folder", t("guide.work.pick"), g.cwd || t("guide.work.pick.sub"))}</div>
          ${g.settings ? `<label class="tk-field"><span>${esc(t("task.opt.permission"))}</span><select data-permission>${(["cli", "ask", "edits", "auto"] as const).map((v) => `<option value="${v}"${v === g.settings!.policy.permission ? " selected" : ""}>${esc(t(`task.opt.permission.${v}`))}</option>`).join("")}</select></label><p class="tk-hint">${esc(t("task.opt.permission.hint"))}</p>` : ""}
          <p class="tk-hint">${esc(t("guide.work.trust"))}</p>`;
      default:
        return `<h3>${esc(t("guide.first"))}</h3><p class="tk-hint">${esc(t("guide.first.sub"))}</p>
          <div class="sp-picks">${[1, 2, ...(g.cwd ? [3] : [])].map((n) => `<button type="button" class="sp-pick" data-example="${n}"><b>${esc(t(`guide.first.ex${n}`))}</b></button>`).join("")}<button type="button" class="sp-pick" data-example="0"><b>${esc(t("guide.first.own"))}</b></button></div>
          ${g.team ? `<div class="sp-note"><b>${esc(t("guide.first.team"))}</b><p>${esc(t("guide.first.team.sub"))}</p><button type="button" class="ghost tk-btn" data-do="to-team">${esc(t("guide.first.team"))}</button></div>` : ""}`;
    }
  }

  function paintGuide(): void {
    if (!guideEl) return;
    const last = g.step === STEPS.length - 1;
    const focused = guideEl.contains(document.activeElement);
    guideEl.innerHTML = `<div class="modal is-framed sp-guide" role="dialog" aria-modal="true" aria-label="${esc(t("guide.title"))}" tabindex="-1">
      <div class="sp-guide-head"><h2>${esc(t("guide.title"))}</h2><small>${g.step + 1} / ${STEPS.length}</small></div>
      <div class="sp-guide-body">${guideBody()}</div>
      <div class="actions"><button type="button" class="ghost" data-do="skip">${esc(t("guide.skip"))}</button><span></span>
        ${g.step ? `<button type="button" class="ghost" data-do="back">${esc(t("guide.back"))}</button>` : ""}
        ${last ? "" : `<button type="button" class="primary" data-do="next">${esc(t("guide.next"))}</button>`}</div>
    </div>`;
    if (focused) focusGuide();
  }

  function closeGuide(): void {
    guideEl?.remove();
    guideEl = null;
    void deps.api.guideDone();
  }

  /** The dialog is drawn anew at every step; the keyboard must not fall out of it. */
  const focusGuide = (): void => (guideEl?.querySelector<HTMLElement>("[data-do=next]") ?? guideEl?.querySelector<HTMLElement>(".modal"))?.focus();

  async function saveSettings(change: (s: TaskSettings) => TaskSettings): Promise<void> {
    if (g.settings) g.settings = await deps.tasks.saveSettings(change(g.settings), g.settings);
  }

  async function guideClick(e: Event): Promise<void> {
    if (toolClick(e, () => { guideEl?.remove(); guideEl = null; }, () => openGuide(STEPS.indexOf("ai")))) return; // still open the next time: signing in is not the end of the guide
    const example = (e.target as HTMLElement).closest<HTMLElement>("[data-example]")?.dataset.example;
    if (example !== undefined) {
      const goal = example === "0" ? "" : t(`guide.first.ex${example}`);
      closeGuide();
      return deps.compose({ goal, cwd: g.cwd || "-" });
    }
    switch ((e.target as HTMLElement).closest<HTMLElement>("[data-do]")?.dataset.do) {
      case "skip": return closeGuide();
      case "back": g.step--; break;
      case "next": g.step++; break;
      case "alone": g.team = false; break;
      case "team": g.team = true; break;
      case "check": return void loadTools();
      case "key": closeGuide(); return deps.openAiSettings();
      case "to-team": closeGuide(); return deps.showTeam();
      case "new-folder": g.cwd = ""; break;
      case "pick-folder": g.cwd = (await deps.pickFolder()) ?? g.cwd; break;
      case "import": {
        g.busy = true;
        paintGuide();
        const r = await deps.api.importOriginal();
        g.busy = false;
        if ("error" in r) showToast(t("guide.import.failed"), "error");
        break;
      }
      default: return;
    }
    paintGuide();
    focusGuide();
  }

  function openGuide(step = 0): void {
    if (guideEl) return;
    guideEl = document.createElement("div");
    guideEl.className = "modal-backdrop";
    g.step = step;
    guideEl.addEventListener("click", (e) => void guideClick(e));
    guideEl.addEventListener("change", (e) => {
      const el = e.target as HTMLSelectElement;
      if (el.matches("[data-default]")) void saveSettings((s) => ({ ...s, defaultProfileId: el.value }));
      if (el.matches("[data-permission]")) void saveSettings((s) => ({ ...s, policy: { ...s.policy, permission: el.value as TaskSettings["policy"]["permission"] } }));
    });
    guideEl.addEventListener("keydown", (e) => {
      if (e.key === "Escape") return closeGuide();
      if (e.key !== "Tab") return;
      const all = [...guideEl!.querySelectorAll<HTMLElement>("button:not(:disabled), select")];
      const edge = e.shiftKey ? all[0] : all.at(-1);
      if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? all.at(-1) : all[0])?.focus(); }
    });
    document.body.append(guideEl);
    // A terminal that has just started takes the keyboard; what is typed belongs to the guide.
    const own = guideEl;
    const keepFocus = (e: FocusEvent): void => {
      if (guideEl !== own) return document.removeEventListener("focusin", keepFocus);
      if (!own.contains(e.target as Node)) focusGuide();
    };
    document.addEventListener("focusin", keepFocus);
    paintGuide();
    focusGuide();
    void Promise.all([deps.api.state(), deps.tasks.state(), deps.api.health()]).then(([s, k, h]) => {
      g.state = s;
      g.settings = k.settings;
      g.has = k;
      g.folder = h.items.find((i) => i.id === "folder")?.detail ?? "";
      tools = h.tools;
      return preferReady().then(paintGuide);
    });
  }

  // ── help and feedback ─────────────────────────────────────────────────

  let health: Health | null = null;
  let unread = false;
  let state: SupportState | null = null;
  let reports: FeedbackView[] = [];
  let team: TeamView | null = null;
  let sending = "";
  const blank = () => ({ kind: "bug" as FeedbackKind, title: "", body: "", shot: null as string | null, log: null as string | null });
  let form = blank();
  /** The report form is open: most who come here only look something up. */
  let writing = false;
  const active = (): boolean => !helpHost.classList.contains("hidden") && helpHost.offsetParent !== null;

  const itemRow = (i: Health["items"][number]): string => {
    const text =
      i.id === "team" ? t(!team?.server ? "help.team.none" : i.ok ? "help.team.online" : "help.team.other")
      : i.id === "updates" ? t(`help.updates.${i.detail}`)
      : i.ok ? i.detail : t(`help.item.${i.id}.fix`);
    return `<li class="sp-row"><b>${esc(t(`help.item.${i.id}`))}</b><small title="${esc(text)}">${esc(text)}</small>${pill(i.ok ? "ok" : "need", i.ok ? "✓" : "!")}</li>`;
  };

  function reportRow(f: FeedbackView): string {
    const spaces = team?.user ? team.workspaces : [];
    const stateText = f.team ? (f.teamState === "waiting" ? t("fb.waiting") : t(`team.status.${f.teamState}`)) : "";
    const ws = spaces[0];
    return `<li class="sp-report" data-report="${esc(f.id)}">
      <div class="sp-row"><b>${esc(f.title)}</b><small>${esc(t(`fb.kind.${f.kind}`))} · ${esc(clockTime(f.at))}</small>
        ${f.team ? pill(f.teamState === "done" ? "ok" : "work", stateText) : `<select data-state aria-label="${esc(f.title)}">${FEEDBACK_STATES.map((s) => `<option value="${s}"${s === f.state ? " selected" : ""}>${esc(t(`fb.state.${s}`))}</option>`).join("")}</select>`}</div>
      <div class="sp-actions">
        ${f.team ? `<button type="button" class="ghost tk-btn" data-do="open">${esc(t("fb.open"))}</button>` : ws ? `<button type="button" class="ghost tk-btn" data-do="to-send" aria-expanded="${sending === f.id}">${esc(t("fb.send"))}</button>` : ""}
        <button type="button" class="ghost tk-btn" data-do="task">${esc(t("fb.task"))}</button>
        <button type="button" class="ghost tk-btn" data-do="export">${esc(t("fb.export"))}</button>
        <button type="button" class="icon ghost" data-do="remove" title="${esc(t("fb.remove"))}" aria-label="${esc(t("fb.remove"))}">${icons.trash(13)}</button>
      </div>
      ${sending === f.id && ws && !f.team ? `<div class="sp-note"><p data-to>${esc(t("fb.send.sub", { name: ws.name }))}</p>
        ${f.files.length ? `<p class="tk-hint">${f.files.map(esc).join(", ")}</p>` : ""}
        <select data-place aria-label="${esc(t("fb.project"))}">${spaces.map((s) => `<optgroup label="${esc(s.name)}"><option value="${esc(s.id)}">${esc(t("fb.project.none"))}</option>${s.projects.filter((p) => !p.archived).map((p) => `<option value="${esc(s.id)} ${esc(p.id)}">${esc(p.name)}</option>`).join("")}</optgroup>`).join("")}</select>
        <button type="button" class="tk-btn" data-do="send">${esc(t("fb.send"))}</button></div>` : ""}
    </li>`;
  }

  function paintHelp(): void {
    if (!active()) return;
    // Redrawn when something arrives; what is being typed stays, and so does the place in it.
    const typing = document.activeElement as HTMLInputElement | null;
    const key = typing && helpHost.contains(typing) ? typing.dataset.f : undefined;
    const caret = key ? typing!.selectionStart : null;
    helpHost.innerHTML = `
      <section><h3>${esc(t("help.state"))}</h3>${unread && !tools ? `<p class="tk-hint">${esc(t("help.state.failed"))}</p>` : toolList()}
        ${health ? `<ul class="sp-list">${health.items.map(itemRow).join("")}</ul>` : ""}
        <div class="sp-actions"><button type="button" class="ghost tk-btn" data-do="check"${tools || unread ? "" : " disabled"}>${icons.refresh(12)} ${esc(t("ai.check"))}</button><button type="button" class="ghost tk-btn" data-do="guide">${esc(t("help.guide"))}</button>${state?.app.custom ? `<button type="button" class="ghost tk-btn" data-do="licenses">${esc(t("help.licenses"))}</button>` : ""}</div>
      </section>
      <section><h3>${esc(t("fb.title"))}</h3>
        <details class="sp-write"${writing || form.title || form.body || form.shot || form.log ? " open" : ""}><summary>${esc(t("fb.write"))}</summary><form class="sp-form">
          <label class="tk-field"><span>${esc(t("fb.kind"))}</span><select data-f="kind">${FEEDBACK_KINDS.map((k) => `<option value="${k}"${k === form.kind ? " selected" : ""}>${esc(t(`fb.kind.${k}`))}</option>`).join("")}</select></label>
          <label class="tk-field"><span>${esc(t("fb.what"))}</span><input data-f="title" maxlength="200" required value="${esc(form.title)}" /></label>
          <label class="tk-field"><span>${esc(t("fb.body"))}</span><textarea data-f="body" rows="4">${esc(form.body)}</textarea></label>
          <p class="tk-hint">${esc(t("fb.screen"))}: ${esc(deps.screenName())}</p>
          <label class="tk-check"><input type="checkbox" data-shot${form.shot ? " checked" : ""}/>${esc(t("fb.shot"))}</label>
          ${form.shot ? `<p class="tk-hint">${esc(t("fb.shot.note"))}</p><img class="sp-shot" alt="${esc(t("fb.shot"))}" src="data:image/png;base64,${form.shot}" />` : ""}
          <label class="tk-check"><input type="checkbox" data-log${form.log ? " checked" : ""}/>${esc(t("fb.log"))}</label>
          <p class="tk-hint">${esc(t("fb.log.note"))}</p>
          ${form.log ? `<details><summary>${esc(t("fb.log.show"))}</summary><pre class="sp-log">${esc(form.log)}</pre></details>` : ""}
          <button type="submit" class="tk-btn">${esc(t("fb.save"))}</button>
        </form></details>
        ${reports.length ? `<h4>${esc(t("fb.list"))}</h4><ul class="sp-list">${reports.map(reportRow).join("")}</ul>` : ""}
      </section>
      <section><h3>${esc(t("help.external"))}</h3><p class="tk-hint">${esc(t("help.external.sub"))}</p>
        ${EXTERNAL.map((id) => { const x = state?.external[id]; return `<label class="tk-check"><input type="checkbox" data-external="${id}"${x?.on ? " checked" : ""}${!x || x.locked ? " disabled" : ""}/>${esc(t(`help.external.${id}`))}${x?.locked ? ` <small class="tk-hint">${esc(t("help.external.locked"))}</small>` : ""}</label>`; }).join("")}
      </section>`;
    helpHost.querySelector<HTMLDetailsElement>(".sp-write")!.ontoggle = (e) => { writing = (e.target as HTMLDetailsElement).open; };
    if (key) {
      const el = helpHost.querySelector<HTMLInputElement>(`[data-f="${key}"]`);
      el?.focus();
      if (el && caret !== null && el.tagName !== "SELECT") el.setSelectionRange(caret, caret);
    }
  }

  async function loadHelp(): Promise<void> {
    [state, reports, team] = await Promise.all([deps.api.state(), deps.api.feedback(), deps.team.state()]);
    paintHelp();
    // Without an answer the page says so and can ask again; it must not say "checking" for ever.
    try {
      health = await deps.api.health();
      tools = health.tools;
      unread = false;
    } catch {
      unread = true;
    }
    paintHelp();
  }

  helpHost.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.f) (form as Record<string, unknown>)[el.dataset.f] = el.value;
  });
  helpHost.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    const report = el.closest<HTMLElement>("[data-report]")?.dataset.report;
    if (el.matches("[data-shot]")) {
      void (el.checked ? deps.behindSettings(() => deps.api.capture()) : Promise.resolve(null)).then((x) => { form.shot = x; paintHelp(); });
    } else if (el.matches("[data-log]")) {
      void (el.checked ? deps.api.diagnostics() : Promise.resolve(null)).then((x) => { form.log = x; paintHelp(); });
    } else if (el.dataset.external) {
      void deps.api.setExternal(el.dataset.external as (typeof EXTERNAL)[number], el.checked).then((s) => { state = s; paintHelp(); });
    } else if (el.matches("[data-state]") && report) {
      void deps.api.setFeedbackState(report, el.value as FeedbackState).then((r) => { reports = r; paintHelp(); });
    } else if (el.matches("[data-place]")) {
      const ws = team?.workspaces.find((s) => s.id === el.value.split(" ")[0]);
      el.parentElement!.querySelector("[data-to]")!.textContent = t("fb.send.sub", { name: ws?.name ?? "" });
    }
  });
  helpHost.addEventListener("submit", (e) => {
    e.preventDefault();
    void deps.api
      .addFeedback({
        input: { kind: form.kind, title: form.title, body: form.body, screen: deps.screenName(), screenshot: Boolean(form.shot), diagnostics: Boolean(form.log) },
        ...(form.shot ? { screenshot: form.shot } : {}),
        ...(form.log ? { diagnostics: form.log } : {}),
      })
      .then(async (r) => {
        if ("error" in r) return showToast(t("fb.failed"), "error");
        form = blank();
        reports = await deps.api.feedback();
        showToast(t("fb.saved"), "ok");
        paintHelp();
      });
  });
  helpHost.addEventListener("click", (e) => {
    if (toolClick(e, deps.closeSettings, deps.openHelp)) return;
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-do]");
    const f = reports.find((x) => x.id === b?.closest<HTMLElement>("[data-report]")?.dataset.report);
    void (async () => {
      switch (b?.dataset.do) {
        case "check": await loadTools(); return loadHelp();
        case "guide": deps.closeSettings(); return openGuide();
        case "licenses": return deps.api.openLicenses();
        case "open": if (f?.team) { deps.closeSettings(); deps.showTeam(f.team); } return;
        case "to-send": sending = sending === f!.id ? "" : f!.id; return paintHelp();
        case "send": {
          const [ws, project] = helpHost.querySelector<HTMLSelectElement>("[data-place]")!.value.split(" ");
          const r = await deps.api.feedbackToTeam(f!.id, ws!, project ?? null);
          showToast(t("error" in r ? "fb.sent.failed" : "fb.sent"), "error" in r ? "error" : "ok");
          sending = "";
          reports = await deps.api.feedback();
          return paintHelp();
        }
        case "task": {
          const files = await deps.api.feedbackFiles(f!.id);
          deps.closeSettings();
          return deps.compose({ goal: `${f!.title}\n\n${feedbackText(f!, { screen: t("fb.screen"), app: "App" })}`, files: files.map((p) => ({ path: p, name: p.split(/[\\/]/).at(-1)! })) });
        }
        case "export": return void deps.api.exportFeedback(f!.id);
        case "remove":
          if (await askFsConfirm({ title: t("fb.remove"), body: f!.title, okLabel: t("fb.remove"), cancelLabel: t("files.dialogCancel") })) reports = await deps.api.removeFeedback(f!.id);
          return paintHelp();
      }
    })();
  });
  deps.team.onChanged((v) => {
    team = v;
    if (active() && reports.some((r) => r.team)) void deps.api.feedback().then((r) => { reports = r; paintHelp(); });
  });

  return { showHelp: () => void loadHelp(), openGuide: () => openGuide(), relabel: () => { paintGuide(); paintHelp(); } };
}
