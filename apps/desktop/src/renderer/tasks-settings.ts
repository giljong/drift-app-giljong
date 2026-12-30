/** Settings › AI team: profiles (tool + account + model), roles, defaults. */
import type { TasksBridge } from "../../electron/preload";
import { GIT_LEVELS } from "../shared/git-policy.js";
import type { ServiceInfo } from "../../electron/tasks/service";
import { agentOf, paysPerCall } from "../shared/connections.js";
import { mayAutoUse, STRENGTHS } from "../shared/routing.js";
import { mountConnections } from "./tasks-connections.js";
import { accountPanel } from "./ai-accounts.js";
import { accountName } from "./account-format.js";
import { handoffBlocked, setHandoffTo } from "../shared/account-policy.js";
import { aiAccountsOf } from "../shared/task-core.js";
import { preferredHome } from "../shared/ai-accounts.js";
import { accountKey, accountUse, AUTO_PROFILE, HANDOFF_MODES, commandKnown, placeWorks, speaksAcp, TASK_AGENTS, TASK_ROLES, type AccountState, type AgentProfile, type TaskAgent, type TaskRole, type TaskSettings } from "../shared/task-core.js";
import { ACP_COMMANDS, placeFrom, profilePlaceHtml } from "./tasks-env.js";
import { mergeSettings } from "../shared/settings-merge.js";
import { getLocale, t } from "./i18n.js";
import { icons } from "./icons.js";
import { agentName, clockTime, esc, whyText } from "./tasks-format.js";
import { showToast } from "./toast.js";
import { loadModels, modelsOf } from "./ai-models.js";
import { codexModels } from "./codex-model.js";

/** `away`: of another computer. Accounts and keys are set up over there, so there is no page for them. */
export function mountTaskSettings(host: HTMLElement, api: TasksBridge, onSaved: () => void, away = false) {
  let s: TaskSettings | null = null;
  /** What `s` was made from: only the difference is written. */
  let stored: TaskSettings | null = null;
  let installed: Record<TaskAgent, boolean> = { claude: true, codex: true, gemini: true, cursor: true, opencode: true, acp: true };
  let missing: string[] = [];
  let hosts: Array<{ id: string; name: string }> = [];
  /** A place that still needs a field, and what a check said. */
  const picked = new Map<string, string>();
  /** What stands in the image field while it cannot be saved. */
  const images = new Map<string, string>();
  const checked = new Map<string, string>();
  const checking = new Map<string, symbol>();
  let accounts: Record<string, AccountState> = {};
  /** The accounts are what most people come for; the rest has pages of its own. */
  let page: "accounts" | "policy" | "advanced" = "accounts";
  const panel = accountPanel(api, {
    change: async (make, quiet) => {
      if (!s) return false;
      const next = make(s);
      if (next === s) return true;
      s = next;
      await save(quiet);
      return writing;
    },
    open: (to) => open(to),
  });
  function open(to: typeof page): void {
    page = to;
    typing = null;
    if (to === "accounts") panel.home();
    render();
    host.closest(".settings-body")?.scrollTo({ top: 0 });
    host.querySelector<HTMLElement>(to === "accounts" ? '[data-act="connect"]' : "[data-page]")?.focus();
  }
  let services: Record<string, ServiceInfo> = {};
  // Its own part of the page: redrawing the settings must not throw away a half-filled form.
  const servicesEl = document.createElement("div");
  servicesEl.className = "tk-services";
  const connections = mountConnections(servicesEl, api, (r) => {
    // Only the services are new; what is being changed here meanwhile stays.
    if (s && stored) s = mergeSettings(r.settings, stored, s);
    else s = r.settings;
    stored = r.settings;
    services = r.services;
    render();
    onSaved();
  });

  /** Tools whose account is a folder; the others keep one sign-in per computer. */
  const hasAccounts = (a: TaskAgent): boolean => a === "claude" || a === "codex";

  function useHtml(p: AgentProfile): string {
    const u = accountUse(accounts[accountKey(p)], Date.now());
    const text = u.state === "out" ? (u.resetsAt ? t("task.use.out", { time: clockTime(u.resetsAt) }) : t("task.use.broken")) : u.left === undefined ? "" : t("task.use.left", { n: String(Math.round(u.left)) });
    return text ? `<small class="${u.state === "out" ? "tk-warn" : "tk-hint"}">${esc(text)}</small>` : "";
  }

  const options = (values: Array<[string, string]>, now: string): string =>
    values.map(([v, l]) => `<option value="${esc(v)}"${v === now ? " selected" : ""}>${esc(l)}</option>`).join("");

  let saves = 0;
  /** The save under way: true when it was kept. */
  let writing: Promise<boolean> = Promise.resolve(true);
  async function save(quiet = false): Promise<void> {
    if (!s) return;
    const mine = ++saves;
    const sent = s;
    const asked = api.saveSettings(sent, stored ?? undefined);
    // The next change is one to this, whether or not the answer is here by then.
    stored = sent;
    writing = asked.then(() => true, () => false);
    let got: TaskSettings;
    try {
      got = await asked;
    } catch (err) {
      showToast(t("task.set.notKept"), "error", { detail: String(err instanceof Error ? err.message : err).slice(0, 300) });
      // Later ones built on this one: what is really stored is shown again.
      const kept = (await api.state()).settings;
      // A later change is under way, or through: what it brings is newer than this.
      if (mine !== saves) return;
      s = stored = kept;
      // What is shown now is what is stored: it can be checked.
      writing = Promise.resolve(true);
      return render();
    }
    // A later save carries this one's changes too; its answer is the one to show.
    if (mine !== saves) return;
    s = stored = got;
    missing = (await api.state()).missing;
    render();
    onSaved();
    const what = (p: AgentProfile | undefined): string => JSON.stringify([p?.command ?? "", p?.model ?? "", p?.configDir ?? "", p?.runtime]);
    const lost = sent.profiles.filter((p) => what(p) !== what(got.profiles.find((q) => q.id === p.id)));
    if (lost.length) showToast(t("task.set.notKept"), "error", { detail: t("task.set.notKept.detail", { name: lost.map((p) => p.label).join(", ") }) });
    else if (!quiet) showToast(t("task.set.saved"), "ok", { ms: 1500 });
  }

  /** A field with words in it that are not taken over yet: drawing anew would throw them away. */
  let typing: HTMLElement | null = null;
  let late = false;
  host.addEventListener("input", (e) => { if ((e.target as HTMLElement).matches("input:not([type=checkbox]), textarea")) typing = e.target as HTMLElement; }, true);
  host.addEventListener("change", () => { typing = null; }, true);
  host.addEventListener("focusout", () => {
    typing = null;
    if (late) render();
  });

  /** Levels the picked model takes; those every model has while it is not known. */
  function codexEfforts(p: AgentProfile): string[] {
    const known = codexModels().find((m) => m.id === p.model)?.efforts ?? [];
    const list = known.length ? known : ["low", "medium", "high", "xhigh"];
    return p.effort && !list.includes(p.effort) ? [...list, p.effort] : list;
  }
  const effortName = (e: string): string => (["low", "medium", "high", "xhigh", "max"].includes(e) ? t(`task.ai.effort.${e}`) : e);

  /** Suggestions only: any other name can still be typed. */
  function modelLists(): string {
    const lists = ["claude", "codex", "gemini"].map((agent): [string, ReturnType<typeof modelsOf>] => [agent, modelsOf(agent)]);
    for (const c of s?.connections ?? []) {
      const models = [...new Set(c.check?.models ?? [])];
      lists.push([`connection-${c.id}`, models.map(id => ({ id, label: id }))]);
    }
    return lists.map(([agent, rows]) => `<datalist id="tk-models-${esc(agent)}">${rows.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join("")}</datalist>`).join("");
  }

  function profileHtml(p: AgentProfile): string {
    const conn = s!.connections.find((c) => c.id === p.connection);
    const builtin = (TASK_AGENTS as readonly string[]).includes(p.id);
    return `
      <div class="tk-profile" data-profile="${esc(p.id)}">
        <label class="tk-field"><span>${esc(t("task.set.label"))}</span><input data-f="label" maxlength="60" value="${esc(p.label)}" /></label>
        <label class="tk-field"><span>${esc(t("task.set.agent"))}</span>${builtin ? `<output>${esc(agentName(p.agent))}</output>` : `<select data-runs>${options([...TASK_AGENTS.map((a): [string, string] => [a, agentName(a)]), ...s!.connections.map((c): [string, string] => [`c:${c.id}`, c.label])], p.connection ? `c:${p.connection}` : p.agent)}</select>`}</label>
        <label class="tk-field"><span>${esc(t("task.set.model"))}</span><input data-f="model" list="tk-models-${conn ? "connection-" + esc(conn.id) : esc(p.agent)}" spellcheck="false" placeholder="${esc(conn?.model || t("task.set.modelHint"))}" value="${esc(p.model ?? "")}" /></label>
        ${p.agent === "codex" && !p.connection ? `<label class="tk-field"><span>${esc(t("task.ai.effort"))}</span><select data-f="effort">${options([["", t("task.set.modelHint")], ...codexEfforts(p).map((e): [string, string] => [e, effortName(e)])], p.effort ?? "")}</select></label>` : ""}
        <label class="tk-field"><span>${esc(t("task.set.strength"))}</span><select data-f="strength">${options([["", t(`task.set.strength.auto`)], ...STRENGTHS.map((x): [string, string] => [x, t(`task.set.strength.${x}`)])], p.strength ?? "")}</select></label>
        ${p.connection || !hasAccounts(p.agent) ? "" : `<label class="tk-field tk-grow"><span>${esc(t("task.account.account"))}</span><select data-f="configDir">${options(aiAccountsOf(s!).filter(a => a.agent === p.agent).map(a => [a.configDir ?? "", accountName(a, aiAccountsOf(s!))]), p.configDir ?? "")}</select></label>`}
        ${conn ? `<small class="tk-hint">${esc(agentName(p.agent))} · ${esc(conn.api === "chat" ? "Chat Completions" : conn.api === "anthropic" ? "Anthropic Messages" : "OpenAI Responses")} ${getLocale() === "ko" ? "호환 연결" : "compatible connection"}</small>` : profilePlaceHtml(p, hosts, picked.get(p.id), checked.get(p.id) ?? "", images.get(p.id))}
        <label class="tk-check"><input type="checkbox" data-transfer-profile ${s!.handoffTo.includes(p.id) && !handoffBlocked(s!, p) ? "checked" : ""}>${getLocale() === "ko" ? "자동 인계 후보" : "Automatic handoff candidate"}</label>
        ${handoffBlocked(s!, p) ? `<small class="tk-warn">${esc(t("acc.adv.handoffOff"))}</small>` : ""}
        <label class="tk-check"><input type="checkbox" data-auto ${mayAutoUse(p, Boolean(conn && paysPerCall(conn))) ? "checked" : ""}/>${esc(t("task.set.auto"))}</label>
        ${builtin ? "" : `<button type="button" class="icon ghost" data-remove title="${esc(t("task.set.remove"))}" aria-label="${esc(t("task.set.remove"))}">${icons.trash(13)}</button>`}
        ${useHtml(p)}
        ${(speaksAcp(p.agent) ? !missing.includes(p.id) || !commandKnown(p) || p.runtime.kind === "ssh" || !placeWorks(p) : installed[p.agent] || !placeWorks(p)) ? "" : `<small class="tk-warn">${esc(t("task.set.missing"))}</small>`}
        ${conn && services[conn.id]?.state !== "ready" ? `<small class="tk-warn">${esc(t(`task.ai.state.${services[conn.id]?.state ?? "unchecked"}`))}</small>` : ""}
      </div>`;
  }

  function render(): void {
    if (!s) return;
    if (typing && host.contains(typing)) return void (late = true);
    late = false;
    const profiles: Array<[string, string]> = s.profiles.map((p) => [p.id, p.label]);
    const auto: [string, string] = [AUTO_PROFILE, t("task.set.autoPick")];
    const p = s.policy;
    const sel = (name: "decisions" | "qa" | "delegation" | "permission" | "handoff" | "git", values: readonly string[]): string =>
      `<label class="tk-field"><span>${esc(t(`task.opt.${name}`))}</span><select data-policy="${name}">${options(values.map((v) => [v, t(`task.opt.${name}.${v}`)]), p[name])}</select></label>`;
    if (page === "accounts") {
      // Its place stays: an open menu, the focus and a sign-in under way are in there.
      if (panel.el.parentElement !== host) host.replaceChildren(panel.el);
      return panel.show(s, accounts, installed);
    }
    const head = (title: string): string => away
      ? `<div class="ib-seg ib-seg-inline" role="tablist">${(["policy", "advanced"] as const).map((k) => `<button type="button" role="tab" aria-selected="${k === page}" class="${k === page ? "on" : ""}" data-page="${k}">${esc(t(`acc.page.${k}`))}</button>`).join("")}</div>`
      : `<button type="button" class="acc-back" data-page="accounts">${icons.chevronRight(14)}<span>${esc(t("acc.back"))}</span></button><h3 class="acc-page-title">${esc(title)}</h3>`;
    host.innerHTML = page === "policy" ? `
      <div class="tk-settings acc-sub">
        ${head(t("acc.page.policy"))}
        <div class="tk-grid">
          ${sel("decisions", ["ask", "recommend", "auto"])}
          ${sel("qa", ["auto", "always", "off"])}
          ${sel("delegation", ["auto", "off"])}
          ${sel("permission", ["cli", "ask", "edits", "auto"])}
          ${sel("git", GIT_LEVELS)}
          <label class="tk-field"><span>${esc(t("task.opt.maxFixRounds"))}</span><input type="number" min="0" max="5" data-rounds value="${p.maxFixRounds}" /></label>
          <label class="tk-field"><span>${esc(t("task.set.maxParallel"))}</span><input type="number" min="1" max="8" data-parallel value="${s.maxParallel}" /></label>
        </div>
        <label class="tk-check"><input type="checkbox" data-fix ${p.autoFix ? "checked" : ""}/>${esc(t("task.opt.autoFix"))}</label>
        <label class="tk-check"><input type="checkbox" data-confirm ${p.confirmResult ? "checked" : ""}/>${esc(t("task.opt.confirmResult"))}</label>
        <label class="tk-check"><input type="checkbox" data-guard ${s.guard ? "checked" : ""}/>${esc(t("task.set.guard"))}</label>
        <label class="tk-check"><input type="checkbox" data-mem ${s.memory ? "checked" : ""}/>${esc(t("task.opt.memory"))}</label>
        <p class="tk-hint">${esc(t("task.opt.decisions.hint"))} ${esc(t("task.opt.permission.hint"))}</p>
        <p class="tk-hint">${esc(t("task.git.scope"))}</p>
      </div>` : `
      <div class="tk-settings acc-sub">
        ${head(t("acc.page.advanced"))}
        <h4>${esc(t("acc.adv.other"))}</h4>
        <p class="tk-hint">${esc(t("acc.adv.other.hint"))}</p>
        <div class="tk-grid">
          ${sel("handoff", [...HANDOFF_MODES])}
          ${s.profiles.slice(0, Math.min(3, s.profiles.length - 1)).map((_p, i) => `<label class="tk-field"><span>${esc(t("task.set.substitute", { n: String(i + 1) }))}</span><select data-to="${i}">${options([["", t("task.set.none")], ...profiles], s!.handoffTo[i] ?? "")}</select></label>`).join("")}
        </div>
        ${away ? "" : `<h4>${esc(t("task.ai.title"))}</h4>
        <div data-services></div>`}
        <h4>${esc(t("task.set.profiles"))}</h4>
        <p class="tk-hint">${esc(t("task.set.profilesHint"))}</p>
        ${s.profiles.map(profileHtml).join("")}
        ${modelLists()}
        <datalist id="tk-acp-commands">${ACP_COMMANDS.map((c) => `<option value="${esc(c)}"></option>`).join("")}</datalist>
        <button type="button" class="ghost tk-btn" data-add>${icons.plus(12)} ${esc(t("task.set.add"))}</button>
        <h4>${esc(t("task.set.roles"))}</h4>
        <p class="tk-hint">${esc(t("task.set.autoHint"))}</p>
        <div class="tk-grid">
          <label class="tk-field"><span>${esc(t("task.set.default"))}</span><select data-default>${options([auto, ...profiles], s.defaultProfileId)}</select></label>
          ${TASK_ROLES.map((r) => `<label class="tk-field"><span>${esc(t(`task.role.${r}`))}</span><select data-role="${r}">${options([["", t("task.set.useDefault")], auto, ...profiles], s!.roles[r] ?? "")}</select></label>`).join("")}
        </div>
        ${away ? "" : `<h4>${esc(t("acc.adv.folder"))}</h4>
        <p class="tk-hint">${esc(t("acc.adv.folder.hint"))}</p>
        <form class="acc-folder" data-folder-form>
          <label class="tk-field"><span>${esc(t("task.set.agent"))}</span><select data-folder-agent>${options([["claude", agentName("claude")], ["codex", agentName("codex")]], "claude")}</select></label>
          <label class="tk-field tk-grow"><span>${esc(t("acc.adv.folder.path"))}</span><input data-folder-path maxlength="500" spellcheck="false" required /></label>
          <button type="submit" class="ghost tk-btn">${esc(t("acc.adv.folder.add"))}</button>
        </form>`}
      </div>`;
    if (page === "policy" || away) return;
    host.querySelector("[data-services]")!.append(servicesEl);
    connections.show({ settings: s, services });
  }

  /** The leave to choose it automatically was given for the program and the place it had. */
  function elsewhere(p: AgentProfile, part: Partial<AgentProfile>): AgentProfile {
    const next = { ...p, ...part };
    if (JSON.stringify([p.command, p.runtime]) !== JSON.stringify([next.command, next.runtime])) delete next.auto;
    return next;
  }

  /** Only that line: a field somebody is typing in stays as it is. */
  function sayCheck(id: string, text: string): void {
    if (text) checked.set(id, text);
    else checked.delete(id);
    const line = [...host.querySelectorAll<HTMLElement>("[data-profile]")].find((x) => x.dataset.profile === id)?.querySelector<HTMLElement>("[data-checked]");
    if (!line) return;
    line.textContent = text;
    line.hidden = !text;
  }

  host.addEventListener("change", (e) => {
    if (!s) return;
    const el = e.target as HTMLInputElement;
    const id = el.closest<HTMLElement>("[data-profile]")?.dataset.profile;
    if (id && el.matches("[data-runs]")) {
      const c = s.connections.find((x) => `c:${x.id}` === el.value);
      s = {
        ...s,
        profiles: s.profiles.map((p) => {
          if (p.id !== id) return p;
          // Account and model belong to what it ran on before, and so does the leave to choose it automatically.
          const { connection: _c, configDir: _d, model: _m, effort: _e, command: _k, auto: _a, ...old } = p;
          for (const m of [checked, picked, images]) m.delete(id);
          const rest = { ...old, runtime: { kind: "local" as const } };
          return c ? { ...rest, agent: agentOf(c.api), connection: c.id } : { ...rest, agent: el.value as TaskAgent, ...preferredHome(s!, el.value) };
        }),
      };
      s = { ...s, handoffTo: s.handoffTo.filter(key => key !== id) };
    } else if (id && el.matches("[data-transfer-profile]")) {
      const rest = s.handoffTo.filter(key => key !== id);
      s = setHandoffTo({ ...s, handoffTo: rest }, el.checked ? [...rest, id] : rest);
    } else if (id && el.matches("[data-auto]")) s = { ...s, profiles: s.profiles.map((p) => (p.id === id ? { ...p, auto: el.checked } : p)) };
    else if (id && el.matches("[data-place], [data-place-image], [data-place-cwd]")) {
      const box = el.closest<HTMLElement>("[data-profile]")!;
      const field = (k: string): string => box.querySelector<HTMLInputElement>(k)?.value ?? "";
      const place = field("[data-place]");
      const runtime = placeFrom(place, field("[data-place-image]"), field("[data-place-cwd]"));
      checked.delete(id);
      if (!runtime) {
        picked.set(id, place);
        images.set(id, field("[data-place-image]"));
        return render();
      }
      picked.delete(id);
      images.delete(id);
      s = { ...s, profiles: s.profiles.map((p) => (p.id === id ? elsewhere(p, { runtime }) : p)) };
    } else if (id && el.dataset.f) {
      checked.delete(id);
      const f = el.dataset.f;
      if (f === "configDir") s = { ...s, handoffTo: s.handoffTo.filter(key => key !== id) };
      // Another model may not take the effort that was picked: the CLI would refuse to start.
      if (f === "model") s = { ...s, profiles: s.profiles.map((p) => (p.id === id && p.effort && !codexModels().find((m) => m.id === el.value.trim())?.efforts.includes(p.effort) ? { ...p, effort: undefined } : p)) };
      s = { ...s, profiles: s.profiles.map((p) => (p.id === id ? (f === "command" ? elsewhere(p, { command: el.value.trim() || undefined }) : { ...p, [f]: el.value.trim() || (f === "label" ? p.label : undefined) }) : p)) };
    } else if (el.matches("[data-default]")) s = { ...s, defaultProfileId: el.value };
    else if (el.dataset.role) {
      const roles = { ...s.roles };
      if (el.value) roles[el.dataset.role as TaskRole] = el.value;
      else delete roles[el.dataset.role as TaskRole];
      s = { ...s, roles };
    } else if (el.dataset.to) {
      const to = [...host.querySelectorAll<HTMLSelectElement>("[data-to]")].map((x) => x.value).filter(Boolean);
      s = setHandoffTo(s, to);
    } else if (el.dataset.policy) s = { ...s, policy: { ...s.policy, [el.dataset.policy]: el.value } };
    else if (el.matches("[data-rounds]")) s = { ...s, policy: { ...s.policy, maxFixRounds: Number(el.value) } };
    else if (el.matches("[data-parallel]")) s = { ...s, maxParallel: Number(el.value) };
    else if (el.matches("[data-fix]")) s = { ...s, policy: { ...s.policy, autoFix: el.checked } };
    else if (el.matches("[data-confirm]")) s = { ...s, policy: { ...s.policy, confirmResult: el.checked } };
    else if (el.matches("[data-guard]")) s = { ...s, guard: el.checked };
    else if (el.matches("[data-mem]")) s = { ...s, memory: el.checked };
    else return;
    void save();
  });
  host.addEventListener("submit", (e) => {
    const form = (e.target as HTMLElement).closest<HTMLElement>("[data-folder-form]");
    if (!form) return;
    e.preventDefault();
    const agent = form.querySelector<HTMLSelectElement>("[data-folder-agent]")!.value as "claude" | "codex";
    const dir = form.querySelector<HTMLInputElement>("[data-folder-path]")!.value.trim();
    if (!dir) return;
    open("accounts");
    panel.connectFolder(agent, dir);
  });
  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!el || !s) return;
    if (el.dataset.page) return open(el.dataset.page as typeof page);
    if (el.matches("[data-add]")) {
      const id = `p-${Date.now().toString(36)}`;
      s = { ...s, profiles: [...s.profiles, { id, label: `Claude Code ${s.profiles.filter((p) => p.agent === "claude").length + 1}`, agent: "claude", ...preferredHome(s, "claude"), runtime: { kind: "local" } }] };
      void save();
    } else if (el.matches("[data-check]")) {
      const id = el.closest<HTMLElement>("[data-profile]")!.dataset.profile!;
      const what = (): string => { const p = s?.profiles.find((x) => x.id === id); return JSON.stringify([p?.agent, p?.command, p?.runtime, picked.get(id)]); };
      const asked = what();
      const mine = Symbol();
      checking.set(id, mine);
      sayCheck(id, t("task.set.checking"));
      void writing.then((kept) => (kept && what() === asked ? api.checkAgent(id) : null)).catch((err) => ({ ok: false as const, error: String(err) })).then((r) => {
        // A newer check speaks for itself.
        if (checking.get(id) !== mine) return;
        checking.delete(id);
        // Changed meanwhile: this says nothing about what is on screen now.
        if (!r || what() !== asked) return sayCheck(id, "");
        sayCheck(id, r.ok
          ? [t("task.set.checkOk", { name: [r.name, r.version].filter(Boolean).join(" ") }), r.tools ? "" : t("task.set.check.noTools"), r.resume ? "" : t("task.set.check.noResume"), r.login ? t("task.set.check.login") : ""].filter(Boolean).join(" ")
          : t("task.set.checkBad", { error: whyText(r.error) }));
      });
    } else if (el.matches("[data-remove]")) {
      const id = el.closest<HTMLElement>("[data-profile]")!.dataset.profile;
      s = { ...s, profiles: s.profiles.filter((p) => p.id !== id) };
      void save();
    }
  });

  return {
    /** `policy`: the setting the user came for. */
    async show(policy?: string): Promise<void> {
      // What the installed tools offer; the fields work without it.
      const before = modelLists();
      // What this computer offers says nothing about another one.
      if (!away) void loadModels().then(() => { if (modelLists() !== before) render(); });
      const st = await api.state();
      // On its way to being saved: shown again it must not be the state before.
      s = s && stored ? mergeSettings(st.settings, stored, s) : st.settings;
      stored = st.settings;
      installed = st.agents;
      accounts = st.accounts;
      services = st.services;
      missing = st.missing;
      hosts = st.hosts;
      page = !policy ? (away ? "policy" : "accounts") : policy === "handoff" ? "advanced" : "policy";
      if (!policy) panel.home();
      render();
      if (!away) void panel.refresh();
      const wanted = policy && host.querySelector<HTMLElement>(`[data-policy="${policy}"], [data-${policy}]`);
      if (wanted) {
        wanted.scrollIntoView({ block: "center" });
        wanted.focus();
      }
    },
  };
}
