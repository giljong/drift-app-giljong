/**
 * Which AI does a new piece of work: service, then model, then account where there are several. Behind each choice
 * stands a profile, but one of a plain account is never listed by its own name: only what the user set up is.
 */
import { accountsOf, defaultAccount, isConnected, isPlain, profileOn, SERVICES, type Service } from "../shared/account-policy.js";
import { accountKey, type AgentProfile, type AiAccount, type TaskSettings } from "../shared/task-core.js";
import { accountName } from "./account-format.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { agentName, esc } from "./tasks-format.js";
import "./ai-accounts.css";

export type AccountChoice = { profileId: string; name: string; isDefault: boolean; out: boolean };
export type AiChoices = {
  services: Array<{ agent: Service; name: string; accounts: AccountChoice[] }>;
  /** AIs with one sign-in per computer. */
  others: Array<{ profileId: string; name: string; out: boolean }>;
  /** Profiles the user set up: a model, a service with a key, another computer. */
  own: Array<{ profileId: string; name: string; out: boolean }>;
};

/** `can`: may be used here at all. `out`: nobody is signed in there. */
export function aiChoices(s: TaskSettings, can: (p: AgentProfile) => boolean, out: (p: AgentProfile) => boolean): AiChoices {
  const taken = new Set<string>();
  const services = SERVICES.flatMap((agent) => {
    const rows = accountsOf(s, agent);
    const home = accountKey(defaultAccount(s, agent));
    const accounts = rows.flatMap((a): AccountChoice[] => {
      const p = profileOn(s, a);
      if (!p || !isPlain(p)) return [];
      taken.add(p.id);
      if (!can(p) || (!isConnected(a) && out(p) && rows.some(isConnected))) return [];
      return [{ profileId: p.id, name: accountName(a, rows), isDefault: accountKey(a) === home, out: out(p) }];
    }).sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
    return accounts.length ? [{ agent, name: agentName(agent), accounts }] : [];
  });
  const rest = s.profiles.filter((p) => !taken.has(p.id) && can(p));
  const single = (p: AgentProfile): boolean => isPlain(p) && p.id === p.agent;
  return {
    services,
    others: rest.filter(single).map((p) => ({ profileId: p.id, name: p.label, out: out(p) })),
    own: rest.filter((p) => !single(p)).map((p) => ({ profileId: p.id, name: [p.label, p.model].filter(Boolean).join(" · "), out: out(p) })),
  };
}

/** A profile in the user's words: its account's name where the service has several, else its own label. */
export function profileName(s: TaskSettings, p: AgentProfile): string {
  if (!isPlain(p) || !(SERVICES as readonly string[]).includes(p.agent)) return p.label;
  const rows = accountsOf(s, p.agent as Service);
  const a = rows.find((x: AiAccount) => accountKey(x) === accountKey(p));
  return a && rows.filter(isConnected).length > 1 ? `${agentName(p.agent)} · ${accountName(a, rows)}` : p.label;
}

export type PickerInput = {
  settings: TaskSettings;
  can: (p: AgentProfile) => boolean;
  out: (p: AgentProfile) => boolean;
  /** The profile to begin with, or `auto`. */
  base: string;
  auto: { value: string; name: string };
  models: (agent: string) => ReadonlyArray<{ id: string; label: string }>;
  /** What is left of an account, in a few words. */
  use: (p: AgentProfile) => string;
};

/**
 * Fills the select for the AI, and `more` with one for the model and one for the account. The value of `lead` is
 * always the profile the work starts with, so whoever reads it needs to know nothing about accounts.
 */
export function aiPicker(lead: HTMLSelectElement, more: HTMLElement, changed: () => void) {
  let picked = false;
  let model = "";
  lead.addEventListener("change", () => { picked = true; model = ""; });
  more.addEventListener("change", (e) => {
    e.stopPropagation();
    const x = e.target as HTMLSelectElement;
    picked = true;
    if (x.matches("[data-pick-model]")) model = x.value;
    else {
      // The option of the service stands for the account that is picked.
      const now = lead.selectedOptions[0];
      if (now) now.value = x.value;
    }
    changed();
  });
  const option = (value: string, name: string, on: boolean, off = false): string => `<option value="${esc(value)}"${on ? " selected" : ""}${off ? " disabled" : ""}>${esc(off ? `${name} · ${t("ai.state.out")}` : name)}</option>`;
  /** The box says the choice in short; the list behind it says all there is to know about each. */
  const chip = (attr: string, icon: string, label: string, now: string, options: string): string => `<label class="tk-chip tk-chip-select" title="${esc(`${label}: ${now}`)}">${icon}<span aria-hidden="true">${esc(now.replace(/@[^\s@]+/, ""))}</span>${icons.chevronDown(12)}<select ${attr} aria-label="${esc(label)}">${options}</select></label>`;

  return {
    /** Another place, or the work was started: the next one begins with the settings again. */
    reset(): void { picked = false; model = ""; },
    get model(): string { return model; },
    render(o: PickerInput): void {
      const c = aiChoices(o.settings, o.can, o.out);
      const all = [...c.services.flatMap((s) => s.accounts), ...c.others, ...c.own];
      const open = (id: string): boolean => id === o.auto.value || all.some((x) => x.profileId === id && !x.out);
      const now = picked && open(lead.value) ? lead.value : open(o.base) ? o.base : o.auto.value;
      const mine = c.services.find((s) => s.accounts.some((a) => a.profileId === now));
      const single = (x: { profileId: string; name: string; out: boolean }): string => option(x.profileId, x.name, x.profileId === now, x.out);
      const group = (label: string, list: string[]): string => (list.length ? `<optgroup label="${esc(label)}">${list.join("")}</optgroup>` : "");
      lead.innerHTML = option(o.auto.value, o.auto.name, now === o.auto.value) +
        c.services.map((s) => {
          const first = s.accounts.find((a) => !a.out) ?? s.accounts[0]!;
          return option(s === mine ? now : first.profileId, s.name, s === mine, first.out);
        }).join("") + c.others.map(single).join("") + group(t("pick.own"), c.own.map(single));
      lead.value = now;
      const name = lead.parentElement?.querySelector("[data-lead-name]");
      if (name) name.textContent = mine?.name ?? all.find((x) => x.profileId === now)?.name ?? o.auto.name;
      const profile = o.settings.profiles.find((p) => p.id === now);
      const models = profile && isPlain(profile) ? o.models(profile.agent) : [];
      if (!models.some((m) => m.id === model)) model = "";
      more.innerHTML = (models.length ? chip("data-pick-model", icons.layers(14), t("pick.models"), models.find((m) => m.id === model)?.label ?? t("pick.models.default"), option("", t("pick.models.default"), !model) + models.map((m) => option(m.id, m.label, m.id === model)).join("")) : "") +
        (mine && mine.accounts.length > 1 ? chip("data-pick-account", icons.user(14), t("pick.accounts"), mine.accounts.find((a) => a.profileId === now)?.name ?? "", mine.accounts.map((a) => {
          const p = o.settings.profiles.find((x) => x.id === a.profileId)!;
          return option(a.profileId, [a.name, a.isDefault ? t("pick.accounts.default") : "", o.use(p)].filter(Boolean).join(" · "), a.profileId === now, a.out);
        }).join("")) : "");
    },
  };
}
