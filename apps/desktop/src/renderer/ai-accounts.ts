import type { TasksBridge } from "../../electron/preload";
import type { AccountReply, AccountRequest } from "../shared/ai-accounts.js";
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
export function profileFromCard(a: AiAccount, profiles: AgentProfile[]): AgentProfile {
  const base = (agentName(a.agent) + " · " + accountLabel(a)).slice(0, 54).trimEnd();
  let label = base;
  for (let n = 2; profiles.some(p => p.label === label); n++) label = base + " " + n;
  return { id: "p-" + crypto.randomUUID(), label, agent: a.agent, configDir: a.configDir,
    runtime: { kind: "local" }, auto: false };
}
const button = (action: string, label = action) =>
  `<button type="button" class="ghost tk-btn" data-act="${action}">${msg(label)}</button>`;

export function accountPanel(api: TasksBridge, save: (rows: AiAccount[]) => void, addProfile: (account: AiAccount) => void) {
  const el = document.createElement("section");
  el.className = "tk-accounts";
  let rows: AiAccount[] = [];
  let settings: TaskSettings;
  let usage: Record<string, AccountState> = {};
  const states = new Map<string, AccountReply>();
  let draft: { agent: AiAccount["agent"] | "gemini"; label: string; dir: string } | undefined;
  let editing = "";
  let pending = "";
  let attempt = "";
  let loginAgent = "";
  let notice = "";
  let retry: AccountRequest | undefined;
  let generation = 0;
  const call = async (req: AccountRequest): Promise<AccountReply> => {
    try { return await api.aiAccount(req); } catch { return { state: "failed" }; }
  };
  function details(a: AiAccount) {
    const key = accountKey(a);
    const status = states.get(key);
    const state = status?.state ?? "checking";
    const info = [status?.email, status?.plan];
    const use = accountUse(usage[key], Date.now());
    if (state === "in") {
      if (use.left !== undefined) info.push(t("task.use.left", { n: String(Math.round(use.left)) }));
      if (use.resetsAt) info.push(t("task.account.reset") + " " + new Date(use.resetsAt).toLocaleString());
    }
    return `<span class="tk-login" data-state="${state}">${msg(state)}</span> ${info.filter(Boolean).map(x => esc(x!)).join(" · ")}`;
  }
  function card(a: AiAccount, i: number) {
    const key = accountKey(a);
    const linked = settings.profiles.filter(p => !p.connection && accountKey(p) === key);
    return `<div class="tk-account" data-row="${i}">
      <div><b>${esc(agentName(a.agent))} · ${esc(accountLabel(a))}</b>
      <span data-status aria-live="polite">${details(a)}</span></div>
      ${editing === key ? `<div><input aria-label="${msg("alias")}" maxlength="60" data-name value="${esc(a.label)}">${button("save")}${button("close","cancel")}</div>` : ""}
      <div><label class="tk-check"><input type="radio" name="preferred-${a.agent}" data-pref ${a.preferred ? "checked" : ""}>${msg("preferred")}</label>
      <label class="tk-check"><input type="checkbox" data-switch ${a.allowSwitch ? "checked" : ""}>${msg("switch")}</label>
      <label>${msg("priority")} <input type="number" min="1" max="999" data-priority value="${a.priority}"></label></div>
      <div><small class="tk-hint">${linked.length ? esc(t("task.set.profiles")) + " · " + linked.map(p => esc(p.label)).join(", ") : msg("noProfile")}</small>
      ${button("addProfile")}</div>
      <div>${button("rename")}${button("login", states.get(key)?.state === "in" ? "relogin" : "login")}${button("logout")}${button("refresh")}${a.configDir ? button("remove") : ""}</div>
      ${a.configDir ? `<details><summary>${esc(t("task.set.configDir"))}</summary>${a.agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"} = ${esc(a.configDir)}</details>` : ""}
    </div>`;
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
      <label class="tk-field">${msg("alias")}<input data-alias maxlength="60" value="${esc(draft.label)}"></label>
      <small class="tk-hint">${msg("hint")}</small>
      <details ${draft.dir ? "open" : ""}><summary>${msg("advanced")}</summary><label class="tk-field">${msg("path")}<input data-dir maxlength="500" value="${esc(draft.dir)}" spellcheck="false"></label></details>
      <div>${button("create", retry ? "retry" : "login")}${button("close", "cancel")}</div>`}</div>` : "";
    el.innerHTML = `<h3>${msg("title")}</h3>
      <div role="status">${pending ? (pending === "logout" ? msg("checking") : msg("wait") + " " + button("browser") +
        (loginAgent === "claude" ? `<details><summary>${msg("extra")}</summary><label class="tk-field">${msg("codeHint")}<input type="password" autocomplete="off" spellcheck="false" maxlength="2048" data-auth-code></label>${button("code")}</details>` : "") + '<span data-login-note></span>') + " " + button("cancel") :
        notice ? msg(notice) + (retry && !draft ? " " + button("retry") : "") : ""}</div>
      <fieldset ${pending ? "disabled" : ""}>${draft ? form : button("add")}
      <small class="tk-hint">${msg("switchHint")}</small>
      <fieldset ${draft ? "disabled" : ""}>${rows.map(card).join("")}</fieldset></fieldset>`;
  }
  async function refresh(list = rows) {
    if (pending) return;
    const mine = ++generation;
    const queue = [...list];
    async function worker() {
      while (queue.length && mine === generation) {
        const a = queue.shift()!;
        const result = await call({ action: "status", agent: a.agent, configDir: a.configDir });
        if (mine !== generation) return;
        states.set(accountKey(a), result);
        const index = rows.findIndex(r => accountKey(r) === accountKey(a));
        const row = el.querySelector(`[data-row="${index}"]`);
        const status = row?.querySelector("[data-status]");
        if (status) status.innerHTML = details(a);
        const login = row?.querySelector('[data-act="login"]');
        if (login) login.textContent = t(result.state === "in" ? "task.account.relogin" : "task.account.login");
      }
    }
    await Promise.all([worker(), worker()]);
  }
  async function execute(req: AccountRequest) {
    if (pending || req.action === "cancel" || req.action === "browser" || req.action === "code") return;
    attempt = crypto.randomUUID();
    loginAgent = req.agent;
    pending = req.action;
    generation++;
    draw();
    el.querySelector("[role=status]")?.scrollIntoView({ block: "nearest" });
    const result = await call({ ...req, attempt });
    pending = "";
    retry = undefined;
    notice = "";
    if (result.state !== (req.action === "logout" ? "out" : "in")) {
      notice = result.state;
      // 취소나 확인 실패 직전 인증이 완료됐을 수 있으므로 재시도는 상태부터 확인한다.
      if (req.action === "login") retry = { ...req, reauthenticate: false };
      else if (req.action === "create" || result.state !== "cancelled") retry = req;
      if (draft && req.action === "create" && result.configDir) draft.dir = result.configDir;
    } else if (req.action === "create" && draft && result.configDir) {
      const added = { agent: req.agent, configDir: result.configDir, label: draft.label.trim(), preferred: false, allowSwitch: false, priority: 100 };
      states.set(accountKey(added), result);
      draft = undefined;
      save([...rows, added]);
    } else states.set(accountKey(req), result);
    draw();
    void refresh(rows.filter(a => !states.has(accountKey(a)) || (req.action !== "create" && accountKey(a) === accountKey(req))));
  }
  el.addEventListener("input", e => {
    const x = e.target as HTMLInputElement;
    if (!draft || pending) return;
    if (x.matches("[data-alias]")) draft.label = x.value;
    if (x.matches("[data-dir]")) draft.dir = x.value;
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
        draft = { agent: x.value, label: "", dir: "" };
        draw();
        el.querySelector<HTMLElement>(draft.agent === "gemini" ? "[data-account-provider]" : "[data-alias]")?.focus();
      }
      return;
    }
    const a = rows[Number(x.closest<HTMLElement>("[data-row]")?.dataset.row)];
    if (!a || pending) return;
    if (x.matches("[data-pref]")) save(rows.map(r => r.agent === a.agent ? { ...r, preferred: r === a } : r));
    if (x.matches("[data-switch]")) save(rows.map(r => r === a ? { ...r, allowSwitch: x.checked } : r));
    if (x.matches("[data-priority]")) save(rows.map(r => r === a ? { ...r, priority: Number(x.value) } : r));
  });
  el.addEventListener("click", e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    const action = b?.dataset.act;
    if (!action) return;
    if (pending) {
      if (action === "cancel") void call({ action });
      if (action === "browser" || action === "code") {
        const current = attempt;
        const field = el.querySelector<HTMLInputElement>("[data-auth-code]");
        const code = field?.value.trim() || "";
        if (action === "code" && field) field.value = "";
        void call(action === "browser" ? { action, attempt } : { action, attempt, code }).then(reply => {
          const note = el.querySelector("[data-login-note]");
          if (note && current === attempt) note.textContent = t(reply.state === "waiting" ? "task.account.checking" : "task.account.notReady");
        });
      }
      return;
    }
    if (action === "retry" && retry) return void execute(retry);
    notice = "";
    retry = undefined;
    const row = b!.closest<HTMLElement>("[data-row]");
    const a = rows[Number(row?.dataset.row)];
    if (action === "add") { editing = ""; draft = { agent: "claude", label: "", dir: "" }; }
    if (action === "close") { draft = undefined; editing = ""; }
    if (action === "create" && draft && draft.agent !== "gemini") {
      if (!draft.label.trim()) return el.querySelector<HTMLInputElement>("[data-alias]")?.focus();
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
      if (action === "refresh") {
        states.delete(key);
        void api.state().then(st => { usage = st.accounts; return refresh(); }).catch(() => { notice = "failed"; draw(); });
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
  return { el, refresh, show(s: TaskSettings, accounts: Record<string, AccountState>) {
    settings = s;
    usage = accounts;
    rows = aiAccountsOf(s);
    draw();
  } };
}
