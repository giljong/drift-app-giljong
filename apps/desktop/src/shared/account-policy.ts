/**
 * What the account screen changes, as whole steps. An account, the profile tasks run it with and the rule for a
 * usage limit are kept in different places; here they are only ever changed together, so the switch on screen
 * is what the engine does.
 */
import { accountKey, accountUse, aiAccountsOf, AUTO_PROFILE, type AccountState, type AgentProfile, type AiAccount, type HandoffMode, type TaskSettings } from "./task-core.js";

export type Service = AiAccount["agent"];
export const SERVICES: readonly Service[] = ["claude", "codex"];
const SERVICE_NAMES: Record<Service, string> = { claude: "Claude Code", codex: "Codex" };

type Kept = Pick<TaskSettings, "aiAccounts" | "accountSwitch" | "profiles" | "roles" | "defaultProfileId" | "policy">;

/** Runs on the CLI's own sign-in on this computer: the only kind an account of the screen stands for. */
export const onAccount = (p: AgentProfile): boolean => !p.connection && !p.command && p.runtime.kind === "local";
/** The account and nothing else: no model, strength or effort the user chose for it. */
export const isPlain = (p: AgentProfile): boolean => onAccount(p) && !p.model && !p.effort && !p.strength;
const uses = (p: AgentProfile, key: string): boolean => onAccount(p) && accountKey(p) === key;

export const accountsOf = (s: Kept, agent: Service): AiAccount[] => aiAccountsOf(s).filter((a) => a.agent === agent);
/** Has been signed in here before, or was set up by the user. The CLI's own folder is always listed, also when nobody ever used it. */
export const isConnected = (a: AiAccount): boolean => Boolean(a.seen || a.label || a.configDir);

/** The account new work of this service runs on: what the default AI uses, else the marked one. */
export function defaultAccount(s: Kept, agent: Service): AiAccount {
  const rows = accountsOf(s, agent);
  const lead = s.profiles.find((p) => p.id === (s.roles.lead ?? s.defaultProfileId));
  return (lead && lead.agent === agent && onAccount(lead) ? rows.find((a) => accountKey(a) === accountKey(lead)) : undefined)
    ?? rows.find((a) => a.preferred) ?? rows[0]!;
}

/** The profile work on this account runs with; the plain one when there are several. */
export function profileOn(s: Pick<Kept, "profiles">, a: Pick<AiAccount, "agent" | "configDir">): AgentProfile | undefined {
  const all = s.profiles.filter((p) => uses(p, accountKey(a)));
  return all.find(isPlain) ?? all[0];
}

/** Name of a profile Drift makes itself. It reaches the AI and the phone, so it never holds the address. */
function autoLabel(s: Kept, a: AiAccount): string {
  const base = `${SERVICE_NAMES[a.agent]} · ${a.label && !a.label.includes("@") ? a.label : "2"}`.slice(0, 54).trimEnd();
  let label = base;
  for (let n = 2; s.profiles.some((p) => p.label === label); n++) label = a.label && !a.label.includes("@") ? `${base} ${n}` : `${SERVICE_NAMES[a.agent]} · ${n}`;
  return label;
}

/** Every account has one profile without a model of its own: made only when there is none. */
function withPlain<T extends Kept>(s: T, a: AiAccount, newId: () => string): { s: T; id: string } {
  const has = s.profiles.find((p) => uses(p, accountKey(a)) && isPlain(p));
  if (has) return { s, id: has.id };
  const made: AgentProfile = { id: newId(), label: autoLabel(s, a), agent: a.agent, ...(a.configDir ? { configDir: a.configDir } : {}), runtime: { kind: "local" }, auto: false };
  return { s: { ...s, profiles: [...s.profiles, made] }, id: made.id };
}

const uuid = (): string => `p-${crypto.randomUUID()}`;
const put = (rows: AiAccount[], key: string, part: Partial<AiAccount>): AiAccount[] => rows.map((a) => (accountKey(a) === key ? { ...a, ...part } : a));

/**
 * New work of this service runs on this account from now on. The default AI and the lead follow when they ran on
 * another account of the same service; a role with a profile of its own keeps it. Tasks that exist are not touched.
 */
export function setDefaultAccount<T extends Kept>(s: T, key: string, newId = uuid): T {
  const rows = aiAccountsOf(s);
  const to = rows.find((a) => accountKey(a) === key);
  if (!to) return s;
  const from = defaultAccount(s, to.agent);
  let next = { ...s, aiAccounts: rows.map((a) => (a.agent === to.agent ? { ...a, preferred: accountKey(a) === key } : a)) };
  const plain = withPlain(next, to, newId);
  next = plain.s;
  const moved = (id: string | undefined): string | undefined => {
    const p = next.profiles.find((x) => x.id === id);
    if (!p || p.agent !== to.agent || !onAccount(p) || accountKey(p) === key) return id;
    // Its model goes along where the other account has it, too.
    return next.profiles.find((x) => uses(x, key) && x.model === p.model && x.effort === p.effort)?.id ?? plain.id;
  };
  const lead = moved(next.roles.lead);
  next = { ...next, defaultProfileId: moved(next.defaultProfileId) ?? next.defaultProfileId, ...(lead ? { roles: { ...next.roles, lead } } : {}) };
  // Automatic choice takes the default account too: "may" is the unset state, so what the user allowed by hand stays.
  const old = accountKey(from);
  const open = ({ auto, ...p }: AgentProfile): AgentProfile => (auto ? { ...p, auto } : p);
  return { ...next, profiles: next.profiles.map((p) => p.id === plain.id ? open(p)
    : old !== key && isPlain(p) && accountKey(p) === old && p.auto === undefined ? { ...p, auto: false } : p) };
}

// ── switching accounts at a usage limit ─────────────────────────────────

/** Billed for what is used, so work never moves there by itself. */
const maySwitchTo = (a: AiAccount): boolean => !a.metered;

/** Accounts to go on with, in order. The default one is not among them: it is where work starts, and may be returned to. */
export function switchTargets(s: Kept, agent: Service): AiAccount[] {
  const rows = accountsOf(s, agent);
  const home = accountKey(defaultAccount(s, agent));
  const plan = s.accountSwitch?.[agent];
  const listed = plan
    ? plan.order.flatMap((k) => rows.find((a) => accountKey(a) === k) ?? [])
    : rows.filter((a) => a.allowSwitch && s.profiles.some((p) => uses(p, accountKey(a)) && p.auto !== false)).sort((a, b) => a.priority - b.priority);
  return listed.filter((a) => accountKey(a) !== home && maySwitchTo(a));
}

/** What really happens at a limit. Settings from before this switch only did it with "hand over" as the general rule. */
export const switchOn = (s: Kept, agent: Service): boolean =>
  (s.accountSwitch?.[agent]?.on ?? s.policy.handoff === "auto") && switchTargets(s, agent).length > 0;

const withPlan = <T extends Kept>(s: T, agent: Service, on: boolean, order: string[]): T => ({ ...s, accountSwitch: { ...s.accountSwitch, [agent]: { on, order } } });

/** Turned on without anybody listed, every other connected account of the service takes over, except those that cost extra. */
export function setSwitch<T extends Kept>(s: T, agent: Service, on: boolean, newId = uuid): T {
  const home = accountKey(defaultAccount(s, agent));
  const listed = switchTargets(s, agent);
  const to = listed.length || !on ? listed : accountsOf(s, agent).filter((a) => accountKey(a) !== home && isConnected(a) && maySwitchTo(a));
  let next = withPlan(s, agent, on, to.map(accountKey));
  if (on) for (const a of [defaultAccount(s, agent), ...to]) next = withPlain(next, a, newId).s;
  return next;
}

/** In or out of the accounts that take over. */
export function allowSwitchTo<T extends Kept>(s: T, key: string, on: boolean, newId = uuid): T {
  const a = aiAccountsOf(s).find((x) => accountKey(x) === key);
  if (!a || (on && !maySwitchTo(a))) return s;
  const order = switchTargets(s, a.agent).map(accountKey).filter((k) => k !== key);
  const next = withPlan(s, a.agent, switchOn(s, a.agent), on ? [...order, key] : order);
  return on ? withPlain(next, a, newId).s : next;
}

export function moveSwitchTarget<T extends Kept>(s: T, key: string, by: -1 | 1): T {
  const a = aiAccountsOf(s).find((x) => accountKey(x) === key);
  if (!a) return s;
  const order = switchTargets(s, a.agent).map(accountKey);
  const at = order.indexOf(key);
  const to = at + by;
  if (at < 0 || to < 0 || to >= order.length) return s;
  [order[at], order[to]] = [order[to]!, order[at]!];
  return withPlan(s, a.agent, switchOn(s, a.agent), order);
}

/**
 * Whether a task may go on with another account of the same service. `mode` is what the task does at a limit:
 * "stop and tell me" chosen for a project or a task wins over the switch, chosen for everything it does not.
 */
export function mayChangeAccount(s: TaskSettings, dir: string, agent: string, mode: HandoffMode): boolean {
  const plan = s.accountSwitch?.[agent as Service];
  if (!plan) return mode === "auto";
  return plan.on && (mode !== "ask" || (s.policy.handoff === "ask" && s.projects[dir]?.policy?.handoff !== "ask"));
}

/** Where work of an account goes on at its limit, best first. Only what the user switched on. */
export function accountSuccessor(s: TaskSettings, from: AgentProfile, accounts: Record<string, AccountState>, now: number,
  usable: (p: AgentProfile) => boolean, tried: ReadonlySet<string>): AgentProfile | undefined {
  if (!onAccount(from) || !s.accountSwitch?.[from.agent as Service]?.on) return;
  const agent = from.agent as Service;
  const home = defaultAccount(s, agent);
  for (const a of [...(maySwitchTo(home) ? [home] : []), ...switchTargets(s, agent)]) {
    const key = accountKey(a);
    if (key === accountKey(from) || tried.has(key) || accountUse(accounts[key], now).state === "out") continue;
    const open = s.profiles.filter((p) => uses(p, key) && usable(p));
    // The same model there, or the one that takes over the task's own model.
    const pick = open.find((p) => p.model === from.model) ?? open.find((p) => !p.model) ?? open[0];
    if (pick) return pick;
  }
}

/** Other AIs that take over when the accounts of a service are used up. Naming one also lifts an earlier "not to this account". */
export function setHandoffTo<T extends Kept & Pick<TaskSettings, "handoffTo">>(s: T, ids: string[]): T {
  const added = s.profiles.filter((p) => ids.includes(p.id) && !s.handoffTo.includes(p.id) && onAccount(p)).map((p) => accountKey(p));
  return { ...s, handoffTo: [...new Set(ids)], aiAccounts: aiAccountsOf(s).map((a) => (added.includes(accountKey(a)) ? { ...a, allowSwitch: true } : a)) };
}
/** Listed, but its account was closed to handing over before. */
export const handoffBlocked = (s: Kept & Pick<TaskSettings, "handoffTo">, p: AgentProfile): boolean =>
  s.handoffTo.includes(p.id) && !p.connection && aiAccountsOf(s).some((a) => accountKey(a) === accountKey(p) && !a.allowSwitch);

// ── connecting and disconnecting ────────────────────────────────────────

export type Identity = Pick<AiAccount, "email" | "plan" | "metered">;

/** What a sign-in check said about an account. The same object when nothing is new, so nothing needs saving. */
export function noteIdentity<T extends Kept>(s: T, key: string, who: Identity): T {
  const rows = aiAccountsOf(s);
  const a = rows.find((x) => accountKey(x) === key);
  if (!a) return s;
  const next: AiAccount = { ...a, seen: true, ...(who.email ? { email: who.email } : {}), ...(who.plan ? { plan: who.plan } : {}) };
  if (who.metered) next.metered = true;
  else delete next.metered;
  // Another person signed in here: what was known belongs to the earlier one.
  if (who.email && a.email && who.email !== a.email && !who.plan) delete next.plan;
  const same = (["seen", "email", "plan", "metered"] as const).every((k) => a[k] === next[k]);
  return same ? s : { ...s, aiAccounts: rows.map((x) => (x === a ? next : x)) };
}

/**
 * A sign-in that worked: the account and its profile, once each. The first one of a service becomes its default, and
 * new work starts on it when the service it was to start on has nobody signed in at all.
 */
export function connectAccount<T extends Kept>(s: T, at: { agent: Service; configDir?: string }, who: Identity = {}, newId = uuid): T {
  const key = accountKey(at);
  const rows = aiAccountsOf(s);
  const first = !rows.some((a) => a.agent === at.agent && accountKey(a) !== key && isConnected(a));
  const known = rows.some((a) => accountKey(a) === key);
  const added = known ? rows : [...rows, { agent: at.agent, ...(at.configDir ? { configDir: at.configDir } : {}), label: "", preferred: false, allowSwitch: false, priority: 100 }];
  let next: T = noteIdentity({ ...s, aiAccounts: added }, key, who);
  next = withPlain(next, aiAccountsOf(next).find((a) => accountKey(a) === key)!, newId).s;
  if (!first) return next;
  next = setDefaultAccount(next, key, newId);
  const lead = next.roles.lead ? undefined : next.profiles.find((p) => p.id === next.defaultProfileId);
  const idle = lead && isPlain(lead) && lead.agent !== at.agent && SERVICES.some((x) => x === lead.agent) && !accountsOf(next, lead.agent as Service).some(isConnected);
  const own = idle && next.profiles.find((p) => uses(p, key) && isPlain(p));
  return own ? { ...next, defaultProfileId: own.id } : next;
}

/** Profiles that go with the account: those Drift made, and those the user set up on it. */
export function linkedProfiles(s: Pick<Kept, "profiles">, key: string): { own: AgentProfile[]; custom: AgentProfile[] } {
  const all = s.profiles.filter((p) => uses(p, key));
  return { own: all.filter(isPlain), custom: all.filter((p) => !isPlain(p)) };
}

/**
 * The account leaves the list. Another account of the service takes over its place as the default, and whatever
 * named its profiles names the default account's instead. The CLI's own folder cannot go away: it only stops
 * being an account the user connected.
 */
export function disconnectAccount<T extends Kept & Pick<TaskSettings, "handoffTo" | "projects">>(s: T, key: string, newId = uuid): T {
  const gone = aiAccountsOf(s).find((a) => accountKey(a) === key);
  if (!gone) return s;
  let next = s;
  const wasDefault = accountKey(defaultAccount(s, gone.agent)) === key;
  const heir = accountsOf(s, gone.agent).find((a) => accountKey(a) !== key && isConnected(a));
  if (wasDefault && heir) next = setDefaultAccount(next, accountKey(heir), newId);
  const plan = next.accountSwitch?.[gone.agent];
  if (plan) next = withPlan(next, gone.agent, plan.on, plan.order.filter((k) => k !== key));
  if (!gone.configDir) {
    const { email: _e, plan: _p, seen: _s, metered: _m, ...bare } = gone;
    return { ...next, aiAccounts: put(aiAccountsOf(next), key, {}).map((a) => (accountKey(a) === key ? { ...bare, label: "", preferred: a.preferred, allowSwitch: false } : a)) };
  }
  const to = defaultAccount(next, gone.agent);
  const kept = accountKey(to) === key ? undefined : profileOn(next, to);
  const dropped = new Set(next.profiles.filter((p) => !p.connection && accountKey(p) === key).map((p) => p.id));
  const other = (id: string): string | undefined => (dropped.has(id) ? kept?.id : id);
  const roles = (r: TaskSettings["roles"]): TaskSettings["roles"] => Object.fromEntries(Object.entries(r).flatMap(([k, id]) => (other(id) ? [[k, other(id)]] : [])));
  return {
    ...next,
    aiAccounts: aiAccountsOf(next).filter((a) => accountKey(a) !== key),
    profiles: next.profiles.filter((p) => !dropped.has(p.id)),
    roles: roles(next.roles),
    defaultProfileId: next.defaultProfileId === AUTO_PROFILE ? AUTO_PROFILE : other(next.defaultProfileId) ?? AUTO_PROFILE,
    handoffTo: next.handoffTo.filter((id) => !dropped.has(id)),
    projects: Object.fromEntries(Object.entries(next.projects).map(([dir, p]) => [dir, p.roles ? { ...p, roles: roles(p.roles) } : p])),
  };
}

/** The account's name; the profile Drift made for it is called the same. An empty name goes back to the address. */
export function renameAccount<T extends Kept>(s: T, key: string, name: string): T {
  const rows = aiAccountsOf(s);
  const a = rows.find((x) => accountKey(x) === key);
  if (!a) return s;
  const label = name.trim().slice(0, 60);
  const next: T = { ...s, aiAccounts: put(rows, key, { label }) };
  if (!a.configDir) return next;
  const mine = s.profiles.find((p) => uses(p, key) && isPlain(p) && p.label.startsWith(`${SERVICE_NAMES[a.agent]} · `));
  if (!mine) return next;
  const rest = { ...next, profiles: next.profiles.filter((p) => p !== mine) };
  return { ...next, profiles: next.profiles.map((p) => (p === mine ? { ...p, label: autoLabel(rest, { ...a, label }) } : p)) };
}
