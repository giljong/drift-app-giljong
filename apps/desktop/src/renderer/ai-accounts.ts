import type { TasksBridge } from "../../electron/preload";
import type { AccountReply, AccountRequest, LoginProgress } from "../shared/ai-accounts.js";
import { accountKey, accountUse, aiAccountsOf, type AiAccount, type AgentProfile, type AccountState, type TaskSettings } from "../shared/task-core.js";
import { t } from "./i18n.js";
import { agentName, esc } from "./tasks-format.js";
import "./ai-accounts.css";

const msg = (name: string) => esc(t("task.account." + name));
const providers = [["deepseek", "DeepSeek"], ["openrouter", "OpenRouter"], ["ollama", "Ollama"], ["custom", ""]] as const;
export function openProvider(value: string): boolean {
  const detail = providers.find(([id]) => id === value)?.[0];
  if (!detail) return false;
  document.dispatchEvent(new CustomEvent("drift:add-provider", { detail }));
  return true;
}
export const accountLabel = (a: AiAccount) => a.label || t("task.account.system");
const accountTitle = (a: AiAccount) => accountLabel(a).startsWith(agentName(a.agent) + " ")
  ? accountLabel(a) : agentName(a.agent) + " · " + accountLabel(a);
export function profileFromCard(a: AiAccount, profiles: AgentProfile[]): AgentProfile {
  const base = accountTitle(a).slice(0, 54).trimEnd();
  let label = base;
  for (let n = 2; profiles.some(p => p.label === label); n++) label = base + " " + n;
  return { id: "p-" + crypto.randomUUID(), label, agent: a.agent, configDir: a.configDir,
    runtime: { kind: "local" }, auto: false };
}
const matchesLocal = (p: AgentProfile, a: AiAccount) =>
  !p.connection && !p.command && p.runtime.kind === "local" && accountKey(p) === accountKey(a);

export function accountProfiles(a: AiAccount, profiles: AgentProfile[], enableSwitch = false) {
  const linked = profiles.filter(p => matchesLocal(p, a));
  if (!linked.length) return [...profiles, { ...profileFromCard(a, profiles), auto: enableSwitch }];
  if (!enableSwitch || linked.some(p => p.auto !== false)) return profiles;
  return profiles.map(p => p === linked[0] ? { ...p, auto: true } : p);
}

export function nextAlias(agent: AiAccount["agent"], rows: AiAccount[]) {
  let n = 1;
  while (rows.some(a => a.agent === agent && accountLabel(a) === agentName(agent) + " " + n)) n++;
  return agentName(agent) + " " + n;
}

const button = (action: string, label = action) =>
  `<button type="button" class="ghost tk-btn" data-act="${action}">${msg(label)}</button>`;

export function accountPanel(api: TasksBridge, save: (rows: AiAccount[], ensure?: AiAccount, enableSwitch?: boolean) => Promise<boolean> | void, addProfile: (account: AiAccount) => void) {
  const el = document.createElement("section");
  el.className = "tk-accounts";
  let rows: AiAccount[] = [];
  let settings: TaskSettings;
  let usage: Record<string, AccountState> = {};
  const states = new Map<string, AccountReply>();
  let draft: { agent: AiAccount["agent"] | "gemini"; label: string; dir: string; advanced?: boolean } | undefined;
  let editing = "";
  let pending = "";
  let attempt = "";
  let phase = "";
  let browser = false;
  let cancelling = false;
  let installed: Partial<Record<AiAccount["agent"], boolean>> = {};
  const expanded = new Set<string>();
  let notice = "";
  let retry: AccountRequest | undefined;
  // Object identity invalidates only this account, including queued background work.
  const requests = new Map<string, { manual: boolean }>();
  const call = async (req: AccountRequest): Promise<AccountReply> => {
    try { return await api.aiAccount(req); } catch { return { state: "failed" }; }
  };
  function details(a: AiAccount) {
    const key = accountKey(a);
    if (requests.get(key)?.manual) return msg("checking");
    const status = states.get(key);
    const state = status?.state ?? "checking";
    const info = [status?.email, status?.plan];
    if (state === "out") info.unshift(t("task.account.installed"));
    const use = accountUse(usage[key], Date.now());
    if (state === "in") {
      if (use.left !== undefined) info.push(t("task.use.left", { n: String(Math.round(use.left)) }));
      if (use.resetsAt) info.push(t("task.account.reset") + " " + new Date(use.resetsAt).toLocaleString());
    }
    if (state === "in") {
      const linked = settings.profiles.some(p => matchesLocal(p, a));
      info.push(t("task.account." + (!linked ? "noProfile" : usage[key]?.broken ? "verifyFailed" : use.state === "out" ? "limited" : "ready")));
    }
    return `<span class="tk-login" data-state="${state}">${msg(status?.reason ?? state)}</span> ${info.filter(Boolean).map(x => esc(x!)).join(" · ")}`;
  }
  function card(a: AiAccount, i: number) {
    const key = accountKey(a);
    const linked = settings.profiles.filter(p => matchesLocal(p, a));
    const signed = states.get(key)?.state === "in";
    const eligible = linked.some(p => p.auto !== false);
    return `<div class="tk-account" data-row="${i}">
      <div><b>${esc(accountTitle(a))}</b>
      <span data-status aria-live="polite">${details(a)}</span></div>
      ${editing === key ? `<div><input aria-label="${msg("alias")}" maxlength="60" data-name value="${esc(a.label)}">${button("save")}${button("close","cancel")}</div>` : ""}
      <div><label class="tk-check"><input type="radio" name="preferred-${a.agent}" data-pref ${a.preferred ? "checked" : ""}>${msg("preferred")}</label>
      <label class="tk-check"><input type="checkbox" data-switch ${a.allowSwitch && eligible ? "checked" : ""}>${msg("switch")}</label>
      </div>
      <div data-account-actions>${button("refresh")}<span data-primary>${signed ? (!linked.length ? button("addProfile", "use") : "") : button("login")}</span></div>
      <details data-manage ${expanded.has(key) ? "open" : ""}><summary>${msg("manage")}</summary>
        <div class="tk-account-tools">${button("rename")}<span data-session>${signed ? button("login", "relogin") + button("logout") : ""}</span>${button("addProfile")}${a.configDir ? button("remove") : ""}</div>
        <label>${msg("priority")} <input type="number" min="1" max="999" data-priority value="${a.priority}"></label>
        ${linked.length ? `<small class="tk-hint">${esc(t("task.set.profiles"))} · ${linked.map(p => esc(p.label)).join(", ")}</small>` : ""}
        ${a.configDir ? `<small class="tk-hint">${esc(t("task.set.configDir"))} · ${esc(a.configDir)}</small>` : ""}
      </details>
    </div>`;
  }
  function progressHtml() {
    return msg(cancelling ? "cancelling" : phase) +
      (cancelling ? "" : (browser ? button("browser") : "") +
      (phase === "needCode" ? `<label class="tk-field">${msg("codeHint")}<input type="password" autocomplete="off" spellcheck="false" maxlength="2048" data-auth-code></label>${button("code")}` : "") +
      '<span data-login-note></span>' + button("cancel"));
  }
  function draw() {
    const form = draft ? `<div class="tk-account">
      <label class="tk-field">${esc(t("task.set.agent"))}<select data-account-provider>
        <option value="claude">Claude Code</option>
        <option value="codex" ${draft.agent === "codex" ? "selected" : ""}>ChatGPT (Codex)</option>
        <option value="gemini" ${draft.agent === "gemini" ? "selected" : ""}>Gemini CLI</option>
        <optgroup label="${msg("external")}">${providers.map(([v, name]) => `<option value="${v}">${name || msg("custom")}</option>`).join("")}</optgroup>
      </select></label>
      ${draft.agent === "gemini" ? `<small class="tk-hint">${msg("gemini")}</small><div>${button("close", "done")}</div>` : `
      <small class="tk-hint">${installed[draft.agent] === false ? msg("missing") : msg("installed") + " · " + msg("hint")}</small>
      <label class="tk-field">${msg("alias")}<input data-alias maxlength="60" value="${esc(draft.label)}" placeholder="${esc(nextAlias(draft.agent, rows))}"></label>
      <details data-advanced ${draft.advanced ? "open" : ""}><summary>${msg("advanced")}</summary><label class="tk-field">${msg("path")}<input data-dir maxlength="500" value="${esc(draft.dir)}" spellcheck="false"></label></details>
      <div>${button("create", retry ? "retry" : "login")}${button("close", "cancel")}</div>`}</div>` : "";
    el.innerHTML = `<h3>${msg("title")}</h3>
      <div role="status">${pending ? progressHtml() :
        notice ? msg(notice) + (retry && !draft ? " " + button("retry") : "") : ""}</div>
      <fieldset ${pending ? "disabled" : ""}>${draft ? form : button("add")}
      <small class="tk-hint">${msg("switchHint")}</small>
      <fieldset ${draft ? "disabled" : ""}>${rows.map(card).join("")}</fieldset></fieldset>`;
  }
  async function refresh(list = rows, manual = false) {
    if (pending) return;
    const queue = list.flatMap(a => {
      const key = accountKey(a);
      const previous = requests.get(key);
      if (previous && (!manual || previous.manual)) return [];
      const token = { manual };
      requests.set(key, token);
      return [{ a, key, token }];
    });
    async function worker() {
      while (queue.length) {
        const { a, key, token } = queue.shift()!;
        if (requests.get(key) !== token) continue;
        let result: AccountReply;
        try {
          if (manual) {
            const snapshot = await api.state();
            if (requests.get(key) !== token) continue;
            const current = snapshot.accounts[key];
            if (current && current.at >= (usage[key]?.at ?? 0)) usage = { ...usage, [key]: current };
          }
          result = await call({ action: "status", agent: a.agent, configDir: a.configDir });
        } catch { result = { state: "failed" }; }
        if (requests.get(key) !== token) continue;
        requests.delete(key);
        states.set(key, result);
        const index = rows.findIndex(r => accountKey(r) === accountKey(a));
        const row = el.querySelector(`[data-row="${index}"]`);
        const status = row?.querySelector("[data-status]");
        if (status) status.innerHTML = details(a);
        const primary = row?.querySelector("[data-primary]");
        const session = row?.querySelector("[data-session]");
        const signed = result.state === "in";
        if (primary) primary.innerHTML = signed
          ? (settings.profiles.some(p => matchesLocal(p, a)) ? "" : button("addProfile", "use")) : button("login");
        if (session) session.innerHTML = signed ? button("login", "relogin") + button("logout") : "";
      }
    }
    await Promise.all([worker(), worker()]);
  }
  el.addEventListener("toggle", e => {
    const element = e.target as HTMLDetailsElement;
    if (draft && element.matches("[data-advanced]")) draft.advanced = element.open;
    if (!element.matches("[data-manage]")) return;
    const a = rows[Number(element.closest<HTMLElement>("[data-row]")?.dataset.row)];
    if (a) element.open ? expanded.add(accountKey(a)) : expanded.delete(accountKey(a));
  }, true);
  async function execute(req: AccountRequest) {
    if (pending || req.action === "cancel" || req.action === "browser" || req.action === "code") return;
    attempt = crypto.randomUUID();
    phase = "toolCheck";
    browser = cancelling = false;
    const current = attempt;
    const off = api.onLoginProgress?.((event: LoginProgress) => {
      if (event.attempt !== current || current !== attempt || cancelling || !pending) return;
      if (phase === event.phase && browser === event.browser) return;
      if (phase === "needCode" && event.phase === phase && event.browser) {
        browser = true;
        el.querySelector("[data-login-note]")?.insertAdjacentHTML("beforebegin", button("browser"));
        return;
      }
      phase = event.phase;
      browser = event.browser;
      const status = el.querySelector("[role=status]");
      if (status) status.innerHTML = progressHtml();
      if (phase === "needCode") el.querySelector<HTMLInputElement>("[data-auth-code]")?.focus();
    });
    pending = req.action;
    if (req.action !== "create") requests.delete(accountKey(req));
    draw();
    el.querySelector("[role=status]")?.scrollIntoView({ block: "nearest" });
    const response = await call({ ...req, attempt });
    off?.();
    if (current !== attempt) return;
    const result: AccountReply = cancelling ? { state: "cancelled", configDir: response.configDir } : response;
    attempt = "";
    const status = el.querySelector("[role=status]");
    if (status) status.textContent = t("task.account.verify");
    retry = undefined;
    notice = "";
    if (result.state !== (req.action === "logout" ? "out" : "in")) {
      notice = result.reason ?? result.state;
      // 취소나 확인 실패 직전 인증이 완료됐을 수 있으므로 재시도는 상태부터 확인한다.
      if (req.action === "login") retry = { ...req, reauthenticate: false };
      else if (req.action === "create" || result.state !== "cancelled") retry = req;
      if (draft && req.action === "create" && result.configDir) draft.dir = result.configDir;
      if (draft && (notice === "folder" || notice === "duplicate")) draft.advanced = true;
    } else if (req.action === "create" && draft && result.configDir) {
      const added = { agent: req.agent, configDir: result.configDir, label: draft.label.trim(), preferred: false, allowSwitch: false, priority: 100 };
      states.set(accountKey(added), result);
      const kept = await save([...rows, added], added);
      if (kept === false) {
        draft.dir = result.configDir;
        notice = "notSaved";
        retry = req;
      } else {
        draft = undefined;
        notice = "connected";
      }
    } else {
      states.set(accountKey(req), result);
      const account = rows.find(a => accountKey(a) === accountKey(req));
      if (result.state === "in" && account) {
        const kept = settings.profiles.some(p => matchesLocal(p, account)) || await save(rows, account);
        notice = kept === false ? "notSaved" : "connected";
        if (kept === false) retry = { ...req, reauthenticate: false };
      }
    }
    pending = "";
    draw();
    void refresh(rows.filter(a => !states.has(accountKey(a)) || (req.action !== "create" && accountKey(a) === accountKey(req))));
  }
  el.addEventListener("input", e => {
    const x = e.target as HTMLInputElement;
    if (!draft || pending) return;
    if (x.matches("[data-alias]")) draft.label = x.value;
    if (x.matches("[data-dir]")) { draft.dir = x.value; draft.advanced = true; }
  });
  el.addEventListener("change", e => {
    const x = e.target as HTMLInputElement;
    if (draft && !pending && x.matches("[data-account-provider]")) {
      notice = "";
      retry = undefined;
      if (openProvider(x.value)) {
        draft = undefined;
        draw();
      } else if (x.value === "claude" || x.value === "codex" || x.value === "gemini") {
        draft = { agent: x.value, label: x.value === "gemini" ? "" : nextAlias(x.value, rows), dir: "" };
        draw();
        el.querySelector<HTMLElement>(draft.agent === "gemini" ? "[data-account-provider]" : "[data-alias]")?.focus();
      }
      return;
    }
    const a = rows[Number(x.closest<HTMLElement>("[data-row]")?.dataset.row)];
    if (!a || pending) return;
    if (x.matches("[data-pref]")) save(rows.map(r => r.agent === a.agent ? { ...r, preferred: r === a } : r));
    if (x.matches("[data-switch]")) {
      const enable = x.checked;
      if (enable && !settings.profiles.some(p => matchesLocal(p, a) && p.auto !== false) &&
          !window.confirm(t("task.account.confirmAuto"))) { x.checked = false; return; }
      void save(rows.map(r => r === a ? { ...r, allowSwitch: enable } : r), enable ? a : undefined, enable);
    }
    if (x.matches("[data-priority]")) save(rows.map(r => r === a ? { ...r, priority: Number(x.value) } : r));
  });
  el.addEventListener("click", e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    const action = b?.dataset.act;
    if (!action) return;
    if (pending) {
      if (!attempt || cancelling) return;
      if (action === "cancel") {
        cancelling = true;
        draw();
        void call({ action, attempt });
      }
      if (action === "browser" || action === "code") {
        const current = attempt;
        const field = el.querySelector<HTMLInputElement>("[data-auth-code]");
        const code = field?.value.trim() || "";
        const control = b as HTMLButtonElement;
        if (control.disabled) return;
        control.disabled = true;
        void call(action === "browser" ? { action, attempt } : { action, attempt, code }).then(reply => {
          if (current !== attempt || cancelling) return;
          control.disabled = false;
          if (reply.state === "waiting" && action === "code" && phase === "needCode" && control.isConnected) {
            phase = "verify";
            browser = false;
            draw();
          } else {
            const note = el.querySelector("[data-login-note]");
            if (note) note.textContent = reply.state === "waiting" ? "" : t("task.account.notReady");
          }
        });
      }
      return;
    }
    if (action === "retry" && retry) return void execute(retry);
    const row = b!.closest<HTMLElement>("[data-row]");
    const a = rows[Number(row?.dataset.row)];
    if (action === "refresh" && a) {
      const status = row?.querySelector?.("[data-status]");
      if (status) {
        // Fewer lines than before would pull the button away from under the pointer: a second click must not hit what comes up.
        // It stays that high with the answer, too, which may be a short one.
        const head = status.parentElement;
        if (head) head.style.minHeight = `${head.offsetHeight}px`;
        status.innerHTML = msg("checking");
      }
      return void refresh([a], true);
    }
    notice = "";
    retry = undefined;
    if (action === "add") { editing = ""; draft = { agent: "claude", label: nextAlias("claude", rows), dir: "" }; }
    if (action === "close") { draft = undefined; editing = ""; }
    if (action === "create" && draft && draft.agent !== "gemini") {
      if (!draft.label.trim()) draft.label = nextAlias(draft.agent, rows);
      const configDir = draft.dir.trim() || undefined;
      const agent = draft.agent;
      if (configDir && rows.some(r => accountKey(r) === accountKey({ agent, configDir }))) notice = "duplicate";
      else if (rows.some(r => r.agent === agent && accountLabel(r) === draft!.label.trim())) notice = "duplicateName";
      else return void execute({ action, agent, configDir });
    }
    if (a) {
      const key = accountKey(a);
      if (action === "addProfile") return addProfile(a);
      if (action === "rename") { draft = undefined; editing = key; }
      if (action === "save") {
        const label = row!.querySelector<HTMLInputElement>("[data-name]")!.value.trim();
        if (!label) return;
        if (rows.some(r => r !== a && r.agent === a.agent && accountLabel(r) === label)) notice = "duplicateName";
        else {
          editing = "";
          save(rows.map(r => r === a ? { ...r, label } : r));
        }
      }
      if (action === "remove" && a.configDir) {
        if (settings.profiles.some(p => !p.connection && accountKey(p) === key)) notice = "linked";
        else if (window.confirm(t("task.account.keep"))) save(rows.filter(r => r !== a));
      }
      if (action === "login" || action === "logout") {
        if (action === "logout" && !window.confirm(t("task.account.confirm"))) return;
        return void execute({ action, agent: a.agent, configDir: a.configDir,
          ...(action === "login" && states.get(key)?.state === "in" ? { reauthenticate: true } : {}) });
      }
    }
    draw();
    if (action === "add") el.querySelector<HTMLElement>("[data-account-provider]")?.focus();
    if (action === "rename") el.querySelector<HTMLInputElement>("[data-name]")?.select();
    if (action === "close") {
      const selector = row ? `[data-row="${row.dataset.row}"] [data-act="rename"]` : '[data-act="add"]';
      el.querySelector<HTMLElement>(selector)?.focus();
    }
    if (notice) el.querySelector("[role=status]")?.scrollIntoView({ block: "nearest" });
  });
  return { el, refresh, show(s: TaskSettings, accounts: Record<string, AccountState>, tools: typeof installed = {}) {
    installed = tools;
    settings = s;
    usage = accounts;
    rows = aiAccountsOf(s);
    const present = new Set(rows.map(accountKey));
    for (const key of requests.keys()) if (!present.has(key)) requests.delete(key);
    for (const key of states.keys()) if (!present.has(key)) states.delete(key);
    if (!pending) draw();
  } };
}
