/**
 * Settings › AI accounts: which accounts are connected, what is left of them, which one new work runs on, and
 * whether work goes on with another one at a limit. How that is kept (profiles, switching order) is in
 * shared/account-policy.ts and never shows here.
 */
import type { TasksBridge } from "../../electron/preload";
import type { AccountReply, AccountRequest, LoginProgress } from "../shared/ai-accounts.js";
import {
  accountsOf, allowSwitchTo, connectAccount, defaultAccount, disconnectAccount, isConnected, linkedProfiles, moveSwitchTarget, noteIdentity,
  renameAccount, SERVICES, setDefaultAccount, setSwitch, switchOn, switchTargets, type Service,
} from "../shared/account-policy.js";
import { accountKey, accountUse, aiAccountsOf, type AccountState, type AiAccount, type TaskSettings } from "../shared/task-core.js";
import { accountName, limitText, planName } from "./account-format.js";
import { askFsConfirm } from "./files-tree.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { agentName, esc } from "./tasks-format.js";
import "./ai-accounts.css";

const say = (key: string, params?: Record<string, string>): string => esc(t(`acc.${key}`, params));

const PROVIDERS = [["deepseek", "DeepSeek"], ["openrouter", "OpenRouter"], ["ollama", "Ollama"], ["custom", ""]] as const;
export function openProvider(value: string): boolean {
  const detail = PROVIDERS.find(([id]) => id === value)?.[0];
  if (!detail) return false;
  document.dispatchEvent(new CustomEvent("drift:add-provider", { detail }));
  return true;
}

export type AccountPanelDeps = {
  /** Changes the settings and keeps them. False: they could not be kept. `quiet`: not something the user did. */
  change: (make: (s: TaskSettings) => TaskSettings, quiet?: boolean) => Promise<boolean>;
  /** Another page of the settings. */
  open: (page: "policy" | "advanced") => void;
};

/** A sign-in or sign-out under way, or how it ended. */
type Flow = {
  kind: "connect" | "login" | "logout";
  agent: Service;
  /** The account it is about; a new one has none before it is there. */
  key?: string;
  request: AccountRequest;
  attempt?: string;
  phase: LoginProgress["phase"] | "cancelling" | "failed";
  browser?: boolean;
  /** The name `acc.err.*` ends with, and what it is about. */
  why?: string;
  who?: string;
};

const CLAUDE_MARK = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 2v16M2 10h16M4.4 4.4l11.2 11.2M15.6 4.4L4.4 15.6" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>`;
const serviceIcon = (agent: Service): string => `<span class="acc-icon" data-agent="${agent}" aria-hidden="true">${agent === "claude" ? CLAUDE_MARK : icons.terminal(16)}</span>`;
const button = (act: string, text: string, kind = "ghost", extra = ""): string => `<button type="button" class="${kind} tk-btn" data-act="${act}" ${extra}>${text}</button>`;

export function accountPanel(api: TasksBridge, deps: AccountPanelDeps) {
  const el = document.createElement("section");
  el.className = "acc";
  let settings: TaskSettings | undefined;
  let usage: Record<string, AccountState> = {};
  let installed: Partial<Record<Service, boolean>> = {};
  const states = new Map<string, AccountReply>();
  /** Checks under way. A newer one, or a sign-in, makes the answer of an older one worthless. */
  const checks = new Map<string, { manual: boolean }>();
  let page: "list" | "pick" | "done" = "list";
  let others = false;
  let flow: Flow | undefined;
  /** What was connected last. */
  let done = "";
  let menu = "";
  let editing = "";
  let notice: { key: string; text: string } | undefined;

  const call = async (req: AccountRequest): Promise<AccountReply> => {
    try { return await api.aiAccount(req); } catch { return { state: "failed" }; }
  };
  const rows = (): AiAccount[] => (settings ? aiAccountsOf(settings) : []);
  const at = (key: string): AiAccount | undefined => rows().find((a) => accountKey(a) === key);
  const nameOf = (a: AiAccount): string => accountName(a, rows());
  /** The CLI's own folder is an account only once somebody has signed in there. */
  const shown = (a: AiAccount): boolean => isConnected(a) || states.get(accountKey(a))?.state === "in" || flow?.key === accountKey(a);
  const service = (agent: Service): AiAccount[] => (settings ? accountsOf(settings, agent).filter(shown) : []);

  // ── what is on screen ─────────────────────────────────────────────────

  function stateHtml(a: AiAccount): string {
    const key = accountKey(a);
    const state = checks.get(key)?.manual ? "checking" : states.get(key)?.state ?? "checking";
    const word = state === "in" || state === "out" || state === "checking" || state === "missing" ? state : "unknown";
    return `<span data-state="${word}">${say(`state.${word}`, { service: agentName(a.agent) })}</span>`;
  }

  /** Refused by its last task, and not simply used up: that says itself when it goes on. */
  const refused = (key: string): boolean => Boolean(usage[key]?.broken) && accountUse({ ...usage[key]!, broken: undefined }, Date.now()).state !== "out";

  function useHtml(a: AiAccount): string {
    const key = accountKey(a);
    const state = states.get(key)?.state;
    if (state && state !== "in") return "";
    if (a.metered) return `<div class="acc-use"><span>${say("use")}</span><b>${say("use.metered")}</b></div>`;
    const u = accountUse(usage[key] && { ...usage[key]!, broken: undefined }, Date.now());
    if (refused(key)) return `<p class="acc-warn">${say("use.broken")}</p>`;
    const left = u.state === "out" ? 0 : u.left;
    // Nothing is known yet: said once, not as a value that is missing.
    if (left === undefined) return state === "in" ? `<p class="acc-hint">${say(a.agent === "claude" ? "use.later" : "use.unknown")}</p>` : "";
    const about = limitText(usage[key], u.resetsAt);
    return `<div class="acc-bar" data-level="${u.state}"><i style="width:${Math.round(left)}%"></i></div>
      <div class="acc-use"><b>${u.state === "out" ? say("use.out") : say("use.left", { n: String(Math.round(left)) })}</b>${about ? `<small>${esc(about)}</small>` : ""}</div>`;
  }

  function detailsHtml(a: AiAccount): string {
    const mail = a.label && a.email && a.label !== a.email ? `<span class="acc-mail">${esc(a.email)}</span>` : "";
    const plan = a.metered ? "" : planName(a);
    return `${mail}${stateHtml(a)}${plan ? `<i aria-hidden="true">·</i><span>${esc(plan)}</span>` : ""}`;
  }

  function menuHtml(id: string, label: string, items: Array<[act: string, text: string, danger?: boolean] | null>): string {
    const open = menu === id;
    return `<span class="acc-more"><button type="button" class="icon ghost" data-act="menu" data-id="${esc(id)}" aria-haspopup="menu" aria-expanded="${open}" aria-label="${esc(label)}" title="${esc(label)}">${icons.more(16)}</button>${open
      ? `<span class="acc-menu" role="menu" aria-label="${esc(label)}">${items.map((x) => (x ? `<button type="button" role="menuitem" tabindex="-1" data-act="${x[0]}"${x[2] ? ' class="danger"' : ""}>${esc(x[1])}</button>` : "<hr>")).join("")}</span>` : ""}</span>`;
  }

  function flowHtml(f: Flow): string {
    if (f.phase === "failed") {
      const name = f.who || (f.key && at(f.key) ? nameOf(at(f.key)!) : agentName(f.agent));
      return `<div class="acc-flow" role="status"><p class="${f.why === "cancelled" ? "" : "acc-warn"}">${say(`err.${f.why}`, { name, service: agentName(f.agent) })}</p>
        <div class="acc-actions">${button("retry", say("retry"), "primary")}${button("flow-close", say("cancel"))}</div></div>`;
    }
    const wait = f.phase === "wait" || f.phase === "needCode";
    return `<div class="acc-flow" role="status"><p><b>${say(`run.${f.phase}`)}</b></p>
      ${f.phase === "wait" ? `<p class="acc-hint">${say("run.wait.hint")}</p>` : ""}
      ${f.phase === "needCode" ? `<label class="tk-field"><span>${say("run.code")}</span><input type="password" autocomplete="off" spellcheck="false" maxlength="2048" data-auth-code></label>` : ""}
      <div class="acc-actions">${f.phase === "needCode" ? button("code", say("run.submit"), "primary") : ""}${wait && f.browser ? button("browser", say("run.browser")) : ""}${f.phase === "cancelling" ? "" : button("cancel", say("cancel"))}</div>
      <p class="acc-warn" data-login-note></p></div>`;
  }

  function rowHtml(a: AiAccount): string {
    const key = accountKey(a);
    const name = nameOf(a);
    const state = states.get(key)?.state;
    const isDefault = accountKey(defaultAccount(settings!, a.agent)) === key;
    const running = flow?.key === key && flow.kind !== "connect" ? flow : undefined;
    return `<div class="acc-row" data-key="${esc(key)}">
      <div class="acc-line">
        <span class="acc-face" aria-hidden="true">${esc([...name][0]?.toUpperCase() ?? "?")}</span>
        <div class="acc-who">${editing === key
          ? `<form class="acc-rename" data-rename><input maxlength="60" data-name aria-label="${say("menu.rename")}" value="${esc(a.label)}" placeholder="${esc(a.email ?? name)}"><button type="submit" class="primary tk-btn">${say("save")}</button>${button("rename-close", say("cancel"))}</form>`
          : `<b title="${esc(name)}">${esc(name)}</b>`}<small data-status aria-live="polite">${detailsHtml(a)}</small></div>
        ${roleHtml(a, isDefault)}
        ${menuHtml(key, t("acc.menu", { name }), [
          ...(isDefault ? [] : [["default", t("acc.menu.default")] as [string, string]]),
          ["rename", t("acc.menu.rename")], ["refresh", t("acc.menu.refresh")],
          ...(state === "in" ? [["login", t("acc.menu.relogin")], ["logout", t("acc.menu.logout")]] as Array<[string, string]> : [["login", t("acc.login")] as [string, string]]),
          null, ["disconnect", t("acc.menu.disconnect"), true],
        ])}
      </div>
      <div data-usage>${useHtml(a)}</div>
      ${notice?.key === key ? `<p class="acc-warn" role="status">${esc(notice.text)}</p>` : ""}
      ${running ? flowHtml(running) : `<div class="acc-actions" data-fix>${fixHtml(a)}</div>`}
    </div>`;
  }
  /** What the account is for: the default one, or which one work goes to when that is used up. */
  function roleHtml(a: AiAccount, isDefault: boolean): string {
    if (isDefault) return `<span class="acc-role is-default">${say("default")}</span>`;
    if (!switchOn(settings!, a.agent)) return "";
    const to = switchTargets(settings!, a.agent);
    const i = to.findIndex((x) => accountKey(x) === accountKey(a));
    return `<span class="acc-role">${i < 0 ? say("role.off") : to.length === 1 ? say("role.next") : say("role.nth", { n: String(i + 1) })}</span>`;
  }

  /** The one thing to do about an account that cannot be used. */
  function fixHtml(a: AiAccount): string {
    const key = accountKey(a);
    const state = checks.get(key)?.manual ? undefined : states.get(key)?.state;
    if (state === "out" || (state === "in" && refused(key))) return button("login", say(state === "in" ? "menu.relogin" : "login"), state === "in" ? "ghost" : "primary");
    return state === "failed" || state === "unknown" ? button("refresh", say("again")) : "";
  }

  /** Where work goes now, and what comes after: the first in the row that is signed in and not used up is in use. */
  function wayHtml(agent: Service): string {
    const s = settings!;
    const chain = [defaultAccount(s, agent), ...switchTargets(s, agent)];
    const then = s.policy.handoff === "auto" && !s.handoffTo.some((id) => s.profiles.some((p) => p.id === id && p.agent !== agent)) ? "wait" : s.policy.handoff;
    const spent = (a: AiAccount): boolean => accountUse(usage[accountKey(a)] && { ...usage[accountKey(a)]!, broken: undefined }, Date.now()).state === "out";
    const now = chain.find((a) => states.get(accountKey(a))?.state === "in" && !refused(accountKey(a)) && !spent(a));
    return `${chain.map((a) => `<li${a === now ? ' class="is-now"' : ""}><b title="${esc(nameOf(a))}">${esc(nameOf(a).replace(/@[^\s@]+/, ""))}</b>${a === now ? `<small>${say("switch.now")}</small>` : spent(a) ? `<small>${say("use.out")}</small>` : ""}</li>`).join("")}<li class="is-end">${say(`switch.end.${then}`)}</li>`;
  }

  function switchHtml(agent: Service, list: AiAccount[]): string {
    if (list.length < 2) return "";
    const s = settings!;
    const home = accountKey(defaultAccount(s, agent));
    const rest = list.filter((a) => accountKey(a) !== home);
    const on = switchOn(s, agent);
    const to = switchTargets(s, agent);
    const can = rest.some((a) => !a.metered);
    const text = !can ? t("acc.switch.none") : [
      t(on ? "acc.switch.on" : "acc.switch.off"),
      ...(on && Object.values(s.projects).some((p) => p.allowedAccounts) ? [t("acc.switch.projects")] : []),
    ].join(" ");
    const order = [...to, ...rest.filter((a) => !to.some((x) => accountKey(x) === accountKey(a)))];
    return `<div class="acc-switch">
      <label class="acc-line"><span class="acc-who"><b>${say("switch")}</b><small>${esc(text)}</small></span>
        <span class="settings-switch"><input type="checkbox" class="settings-toggle" role="switch" data-switch="${agent}" ${on ? "checked" : ""} ${can ? "" : "disabled"}><span class="settings-switch-track"></span></span></label>
      ${on && can ? `<ol class="acc-way" data-way="${agent}" aria-label="${say("switch.way")}">${wayHtml(agent)}</ol>` : ""}
      ${on && rest.length > 1 ? `<ol class="acc-order" aria-label="${say("switch.targets")}">${order.map((a) => {
        const i = to.findIndex((x) => accountKey(x) === accountKey(a));
        const name = nameOf(a);
        const move = (act: "up" | "down", off: boolean): string => `<button type="button" class="icon ghost" data-act="${act}" aria-label="${say(`switch.${act}`, { name })}" title="${say(`switch.${act}`, { name })}" ${off ? "disabled" : ""}>${act === "up" ? icons.chevronUp(14) : icons.chevronDown(14)}</button>`;
        return `<li data-target="${esc(accountKey(a))}"><label><input type="checkbox" data-allow ${i >= 0 ? "checked" : ""} ${a.metered ? "disabled" : ""}><span title="${esc(name)}">${esc(name)}</span></label>${a.metered ? `<small>${say("switch.metered")}</small>` : i >= 0 ? move("up", i === 0) + move("down", i === to.length - 1) : ""}</li>`;
      }).join("")}</ol>` : ""}
    </div>`;
  }

  function cardHtml(agent: Service): string {
    const list = service(agent);
    if (!list.length) return "";
    const home = accountKey(defaultAccount(settings!, agent));
    list.sort((a, b) => Number(accountKey(b) === home) - Number(accountKey(a) === home));
    return `<section class="acc-card" data-service="${agent}">
      <div class="acc-line acc-head">${serviceIcon(agent)}<h4>${esc(agentName(agent))}</h4><small>${say(list.length === 1 ? "count.1" : "count", { n: String(list.length) })}</small>
        ${menuHtml(`service:${agent}`, t("acc.menu", { name: agentName(agent) }), [["refresh-all", t("acc.menu.refreshAll")], ["add-here", t("acc.menu.add")]])}</div>
      ${list.map(rowHtml).join("")}${switchHtml(agent, list)}</section>`;
  }

  const linkHtml = (act: string, title: string, hint: string): string =>
    `<button type="button" class="acc-link" data-act="${act}"><span class="acc-who"><b>${title}</b><small>${hint}</small></span>${icons.chevronRight(14)}</button>`;

  function pickHtml(): string {
    if (flow) return `<h3>${say("run.title", { service: agentName(flow.agent) })}</h3>${flowHtml(flow)}`;
    const choice = (value: string, icon: string, title: string, hint: string): string =>
      `<button type="button" class="acc-link" data-act="pick" data-value="${value}">${icon}<span class="acc-who"><b>${esc(title)}</b><small>${hint}</small></span>${icons.chevronRight(14)}</button>`;
    return `<h3>${say("pick")}</h3>
      <div class="acc-card acc-choices">${SERVICES.map((a) => choice(a, serviceIcon(a), agentName(a), say(installed[a] === false ? "pick.missing" : `pick.${a}`))).join("")}</div>
      <details class="acc-others" ${others ? "open" : ""}><summary>${say("pick.other")}</summary><div class="acc-card acc-choices">
        <div class="acc-link"><span class="acc-who"><b>Gemini</b><small>${say("pick.gemini")}</small></span></div>
        ${PROVIDERS.map(([id, name]) => choice(id, "", name || t("acc.pick.custom"), say(id === "ollama" ? "pick.ollama" : "pick.key"))).join("")}</div></details>`;
  }

  function doneHtml(): string {
    const a = at(done);
    if (!a) return "";
    const lead = settings!.roles.lead ?? settings!.defaultProfileId;
    const text = accountKey(defaultAccount(settings!, a.agent)) !== done ? "second" : linkedProfiles(settings!, done).own.some((p) => p.id === lead) ? "default" : "other";
    return `<div class="acc-flow" role="status"><h3>${say("done", { name: nameOf(a) })}</h3><p class="acc-hint">${say(`done.${text}`, { service: agentName(a.agent) })}</p>
      <div class="acc-actions">${button("back", say("done.ok"), "primary")}${button("connect", say("done.more"))}</div></div>`;
  }

  function listHtml(): string {
    const cards = SERVICES.map(cardHtml).join("");
    const waiting = SERVICES.some((agent) => settings && accountsOf(settings, agent).some((a) => !isConnected(a) && !states.has(accountKey(a))));
    const keys = settings?.connections ?? [];
    return `<div class="acc-line acc-top"><h3>${say("title")}</h3>${cards ? button("connect", `${icons.plus(14)} ${say("connect")}`, "primary") : ""}</div>
      <p class="acc-hint">${say("lead")}</p>
      ${cards || (waiting ? `<p class="acc-empty" role="status">${say("checkingAll")}</p>` : `<div class="acc-empty"><b>${say("empty")}</b><p class="acc-hint">${say("empty.hint")}</p>${button("connect", say("connect"), "primary")}</div>`)}
      ${keys.length ? `<section class="acc-card acc-choices">${linkHtml("keys", say("api"), esc(keys.map((c) => c.label).join(", ")))}</section>` : ""}
      <nav class="acc-pages">${linkHtml("policy", say("page.policy"), say("page.policy.hint"))}${linkHtml("advanced", say("page.advanced"), say("page.advanced.hint"))}</nav>`;
  }

  function draw(): void {
    if (!settings) return;
    if (page === "done" && !at(done)) page = "list";
    el.innerHTML = page === "list" ? listHtml()
      : `${flow && flow.phase !== "failed" ? "" : `<button type="button" class="acc-back" data-act="back">${icons.chevronRight(14)}<span>${say("back")}</span></button>`}${page === "done" ? doneHtml() : pickHtml()}`;
  }

  /** Only what a check found out about one account: an open menu, a name being typed and the focus stay. */
  function drawRow(key: string): void {
    const a = at(key);
    const row = [...el.querySelectorAll<HTMLElement>("[data-key]")].find((x) => x.dataset.key === key);
    if (!a || !row) return page === "list" && !menu && !editing && !flow ? draw() : undefined;
    row.querySelector("[data-status]")!.innerHTML = detailsHtml(a);
    row.querySelector("[data-usage]")!.innerHTML = useHtml(a);
    const fix = row.querySelector("[data-fix]");
    if (fix) fix.innerHTML = fixHtml(a);
    const way = el.querySelector(`[data-way="${a.agent}"]`);
    if (way) way.innerHTML = wayHtml(a.agent);
  }

  // ── checking ──────────────────────────────────────────────────────────

  async function refresh(list = rows(), manual = false): Promise<void> {
    const queue = list.flatMap((a) => {
      const key = accountKey(a);
      const before = checks.get(key);
      if (flow?.key === key || (before && (!manual || before.manual))) return [];
      const token = { manual };
      checks.set(key, token);
      if (manual) drawRow(key);
      return [{ a, key, token }];
    });
    async function worker(): Promise<void> {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { a, key, token } = next;
        if (checks.get(key) !== token) continue;
        let result: AccountReply;
        try {
          if (manual) {
            const now = (await api.state()).accounts[key];
            if (checks.get(key) !== token) continue;
            if (now && now.at >= (usage[key]?.at ?? 0)) usage = { ...usage, [key]: now };
          }
          result = await call({ action: "status", agent: a.agent, ...(a.configDir ? { configDir: a.configDir } : {}) });
        } catch { result = { state: "failed" }; }
        if (checks.get(key) !== token) continue;
        checks.delete(key);
        note(key, result);
        drawRow(key);
      }
    }
    await Promise.all([worker(), worker()]);
  }

  /** What an answer says about the account: its state for now, who it is for good. */
  function note(key: string, result: AccountReply): void {
    states.set(key, result);
    if (result.windows) {
      const { broken: _b, ...rest } = usage[key] ?? { at: 0 };
      usage = { ...usage, [key]: { ...rest, windows: result.windows, at: Date.now() } };
    }
    if (result.state !== "in" || !settings) return;
    if (noteIdentity(settings, key, result) !== settings) void deps.change((s) => noteIdentity(s, key, result), true);
  }

  // ── signing in and out ────────────────────────────────────────────────

  async function run(f: Flow): Promise<void> {
    if (flow?.attempt) return;
    const attempt = crypto.randomUUID();
    flow = { ...f, attempt, phase: "prepare", browser: false, why: undefined, who: undefined };
    menu = editing = "";
    notice = undefined;
    if (f.key) checks.delete(f.key);
    const mine = (): boolean => flow?.attempt === attempt;
    const off = api.onLoginProgress?.((e) => {
      if (e.attempt !== attempt || !mine() || flow!.phase === "cancelling" || (flow!.phase === e.phase && flow!.browser === e.browser)) return;
      const typed = el.querySelector<HTMLInputElement>("[data-auth-code]")?.value;
      flow = { ...flow!, phase: e.phase, browser: e.browser };
      draw();
      const code = el.querySelector<HTMLInputElement>("[data-auth-code]");
      if (code && typed) code.value = typed;
      code?.focus();
    });
    draw();
    el.querySelector(".acc-flow")?.scrollIntoView({ block: "nearest" });
    const answer = await call({ ...f.request, attempt } as AccountRequest);
    off?.();
    if (!mine()) return;
    const failed = (why: string, request = f.request, who?: string): void => {
      flow = { ...f, request, phase: "failed", why, who };
      draw();
      if (f.key) void refresh(rows().filter((a) => accountKey(a) === f.key));
    };
    const { agent } = f;
    const configDir = answer.configDir ?? ("configDir" in f.request ? f.request.configDir : undefined);
    // The folder is there already, and the sign-in may be through: the next try finds that out first.
    const again: AccountRequest = f.request.action === "create" ? { ...f.request, ...(answer.reason === "sameAccount" ? {} : configDir ? { configDir } : {}) }
      : { ...(f.request as Extract<AccountRequest, { agent: Service }>), reauthenticate: false };
    if (flow!.phase === "cancelling") return failed("cancelled", again);
    if (answer.state !== (f.kind === "logout" ? "out" : "in")) return failed(answer.reason ?? answer.state, f.kind === "logout" ? f.request : again, answer.email);
    const key = accountKey({ agent, configDir });
    if (f.kind === "logout") {
      states.set(key, answer);
      flow = undefined;
      return draw();
    }
    const kept = await deps.change((s) => connectAccount(s, { agent, ...(configDir ? { configDir } : {}) }, answer), true);
    if (!mine()) return;
    if (!kept) return failed("notSaved", again);
    flow = undefined;
    note(key, answer);
    if (f.kind === "connect") {
      page = "done";
      done = key;
    }
    draw();
    if (page === "done") el.querySelector<HTMLElement>('[data-act="back"].primary')?.focus();
  }

  /** The CLI's own folder first, while nobody uses it; from then on every account has a folder of its own. */
  async function connect(agent: Service): Promise<void> {
    page = "pick";
    const own = rows().find((a) => a.agent === agent && !a.configDir);
    const key = accountKey({ agent });
    if (own && !isConnected(own) && states.get(key)?.state !== "in") {
      return run({ kind: "connect", agent, phase: "prepare", request: { action: "login", agent } });
    }
    return run({ kind: "connect", agent, phase: "prepare", request: { action: "create", agent } });
  }

  /** From the advanced page: a folder that has a sign-in already, or gets one. */
  function connectFolder(agent: Service, configDir: string): void {
    page = "pick";
    if (at(accountKey({ agent, configDir }))) {
      flow = { kind: "connect", agent, phase: "failed", why: "duplicate", request: { action: "create", agent, configDir } };
      return draw();
    }
    void run({ kind: "connect", agent, phase: "prepare", request: { action: "create", agent, configDir } });
  }

  async function logout(a: AiAccount): Promise<void> {
    const body = [t("acc.logout.body"), ...(a.configDir ? [] : [t("acc.logout.cli", { service: agentName(a.agent) })])].join("\n");
    if (!await askFsConfirm({ title: t("acc.logout.title", { name: nameOf(a) }), body, okLabel: t("acc.menu.logout"), cancelLabel: t("acc.cancel") })) return;
    await run({ kind: "logout", agent: a.agent, key: accountKey(a), phase: "verify", request: { action: "logout", agent: a.agent, ...(a.configDir ? { configDir: a.configDir } : {}) } });
  }

  const FINISHED = ["done", "cancelled", "failed"];
  async function disconnect(a: AiAccount): Promise<void> {
    const key = accountKey(a);
    const name = nameOf(a);
    const fail = (text: string): void => { notice = { key, text }; draw(); };
    const now = await api.state().catch(() => undefined);
    if (!now || !settings) return fail(t("acc.err.failed"));
    const linked = linkedProfiles(settings, key);
    const ids = new Set([...linked.own, ...linked.custom].map((p) => p.id));
    const busy = now.tasks.filter((x) => ids.has(x.profileId) && !FINISHED.includes(x.status));
    if (busy.length) {
      return fail(t("acc.drop.busy.body", { list: busy.slice(0, 3).map((x) => x.title).join(", ") + (busy.length > 3 ? " …" : "") }));
    }
    const after = disconnectAccount(settings, key);
    const heir = defaultAccount(after, a.agent);
    const wasDefault = accountKey(defaultAccount(settings, a.agent)) === key;
    // A folder Drift made is of no use to anybody else: no sign-in is left behind in it.
    const ours = !a.configDir || a.configDir.replace(/\\/g, "/").includes(`/ai-accounts/${a.agent}/`);
    const body = [
      t(ours ? "acc.drop.body" : "acc.drop.folder"),
      ...(a.configDir ? [] : [t("acc.logout.cli", { service: agentName(a.agent) })]),
      ...(wasDefault && accountKey(heir) !== key ? [t("acc.drop.default", { name: nameOf(heir) })] : []),
      ...(a.configDir && linked.custom.length ? [t("acc.drop.profiles", { list: linked.custom.map((p) => p.label).join(", ") })] : []),
    ].join("\n");
    if (!await askFsConfirm({ title: t("acc.drop.title", { name }), body, okLabel: t("acc.menu.disconnect"), cancelLabel: t("acc.cancel"), danger: true })) return;
    const state = states.get(key)?.state;
    if (ours && state !== "out" && state !== "missing") {
      await run({ kind: "logout", agent: a.agent, key, phase: "verify", request: { action: "logout", agent: a.agent, ...(a.configDir ? { configDir: a.configDir } : {}) } });
      if (states.get(key)?.state !== "out") {
        flow = undefined;
        return fail(t("acc.err.logout"));
      }
    }
    if (!await deps.change((s) => disconnectAccount(s, key))) return fail(t("acc.err.failed"));
    draw();
  }

  // ── what the user does ────────────────────────────────────────────────

  const keyOf = (x: HTMLElement): string => x.closest<HTMLElement>("[data-key]")?.dataset.key ?? "";

  function openMenu(id: string): void {
    menu = menu === id ? "" : id;
    draw();
    const list = el.querySelector<HTMLElement>("[role=menu]");
    list?.scrollIntoView({ block: "nearest" });
    list?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }
  function closeMenu(focus = true): void {
    const id = menu;
    menu = "";
    draw();
    if (focus) [...el.querySelectorAll<HTMLElement>('[data-act="menu"]')].find((x) => x.dataset.id === id)?.focus();
  }

  el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    const act = b?.dataset.act;
    if (!act) {
      if (menu) closeMenu(false);
      return;
    }
    if (flow?.attempt) return void during(act);
    const key = keyOf(b!);
    const a = at(key);
    const agent = b!.closest<HTMLElement>("[data-service]")?.dataset.service as Service | undefined;
    if (act === "menu") return openMenu(b!.dataset.id ?? "");
    notice = undefined;
    menu = "";
    if (act === "connect") { page = "pick"; flow = undefined; others = false; }
    else if (act === "back" || act === "flow-close") { if (act === "back" || page !== "pick") page = "list"; flow = undefined; }
    else if (act === "retry" && flow) return void run(flow);
    else if (act === "pick") {
      const value = b!.dataset.value!;
      if (value === "claude" || value === "codex") return void connect(value);
      page = "list";
      draw();
      deps.open("advanced");
      openProvider(value);
      return;
    } else if (act === "policy" || act === "advanced") { draw(); return deps.open(act); }
    else if (act === "keys") { draw(); return deps.open("advanced"); }
    else if (act === "refresh-all" && agent) { draw(); return void refresh(service(agent), true); }
    else if (act === "add-here" && agent) return void connect(agent);
    else if (act === "rename-close") editing = "";
    else if ((act === "up" || act === "down")) {
      const target = b!.closest<HTMLElement>("[data-target]")!.dataset.target!;
      void deps.change((s) => moveSwitchTarget(s, target, act === "up" ? -1 : 1));
      return;
    } else if (a) {
      if (act === "default") return void deps.change((s) => setDefaultAccount(s, key));
      if (act === "rename") editing = key;
      if (act === "refresh") { draw(); return void refresh([a], true); }
      if (act === "logout") { draw(); return void logout(a); }
      if (act === "disconnect") { draw(); return void disconnect(a); }
      if (act === "login") return void run({ kind: "login", agent: a.agent, key, phase: "prepare",
        request: { action: "login", agent: a.agent, ...(a.configDir ? { configDir: a.configDir } : {}), ...(states.get(key)?.state === "in" ? { reauthenticate: true } : {}) } });
    }
    draw();
    if (act === "rename") el.querySelector<HTMLInputElement>("[data-name]")?.select();
    if (act === "connect") el.querySelector<HTMLElement>('[data-act="pick"]')?.focus();
  });

  /** While a sign-in is open only that can be gone on with. */
  function during(act: string): void {
    const f = flow!;
    const attempt = f.attempt!;
    if (f.phase === "cancelling") return;
    if (act === "cancel") {
      flow = { ...f, phase: "cancelling" };
      draw();
      void call({ action: "cancel", attempt });
      return;
    }
    if (act !== "browser" && act !== "code") return;
    const code = el.querySelector<HTMLInputElement>("[data-auth-code]")?.value.trim() ?? "";
    void call(act === "browser" ? { action: "browser", attempt } : { action: "code", attempt, code }).then((reply) => {
      if (flow?.attempt !== attempt || flow.phase === "cancelling") return;
      if (reply.state === "waiting" && act === "code") {
        flow = { ...flow, phase: "verify", browser: false };
        return draw();
      }
      const note = el.querySelector("[data-login-note]");
      if (note) note.textContent = reply.state === "waiting" ? "" : t("acc.run.notReady");
    });
  }

  el.addEventListener("submit", (e) => {
    const form = (e.target as HTMLElement).closest<HTMLElement>("[data-rename]");
    if (!form) return;
    e.preventDefault();
    const key = keyOf(form);
    const a = at(key);
    const label = form.querySelector<HTMLInputElement>("[data-name]")!.value.trim();
    if (!a) return;
    if (label && rows().some((x) => x.agent === a.agent && accountKey(x) !== key && nameOf(x) === label)) {
      notice = { key, text: t("acc.err.name") };
      return draw();
    }
    editing = "";
    notice = undefined;
    draw();
    void deps.change((s) => renameAccount(s, key, label));
  });
  el.addEventListener("toggle", (e) => { if ((e.target as HTMLElement).matches(".acc-others")) others = (e.target as HTMLDetailsElement).open; }, true);
  el.addEventListener("change", (e) => {
    const x = e.target as HTMLInputElement;
    // Settings show the whole page anew: these are not theirs.
    if (x.matches("[data-switch]")) void deps.change((s) => setSwitch(s, x.dataset.switch as Service, x.checked));
    else if (x.matches("[data-allow]")) void deps.change((s) => allowSwitchTo(s, x.closest<HTMLElement>("[data-target]")!.dataset.target!, x.checked));
  });
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.target as HTMLElement).matches("[data-auth-code]")) { e.preventDefault(); return during("code"); }
    if (e.key === "Escape" && (menu || editing)) {
      // Only this, not the settings around it.
      e.stopPropagation();
      if (menu) return closeMenu();
      editing = "";
      return draw();
    }
    if (!menu || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const items = [...el.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  });
  document.addEventListener?.("pointerdown", (e) => { if (menu && !el.contains(e.target as Node)) closeMenu(false); });

  return {
    el,
    refresh,
    connectFolder,
    /** The user came to the page anew. */
    home(): void {
      if (flow?.attempt) return;
      page = "list";
      flow = undefined;
      notice = undefined;
      menu = editing = "";
    },
    show(s: TaskSettings, accounts: Record<string, AccountState>, tools: typeof installed = {}): void {
      settings = s;
      installed = tools;
      for (const [key, x] of Object.entries(accounts)) if (x.at >= (usage[key]?.at ?? 0)) usage = { ...usage, [key]: x };
      const there = new Set(rows().map(accountKey));
      for (const key of [...checks.keys()]) if (!there.has(key)) checks.delete(key);
      for (const key of [...states.keys()]) if (!there.has(key)) states.delete(key);
      // An open menu or a name being typed is not taken away by news from elsewhere.
      if (menu || editing) for (const a of rows()) drawRow(accountKey(a));
      else if (!flow?.attempt) draw();
    },
  };
}
