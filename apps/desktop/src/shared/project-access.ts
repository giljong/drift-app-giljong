import { accountKey, accountUse, pickSuccessor, projectKey, settingsFor, type AccountState, type AgentProfile, type TaskSettings } from "./task-core";
import { pickAccountSuccessor } from "./ai-accounts";
import { paysPerCall } from "./connections";

export type ProjectAccess = {
  allowedAccounts?: string[];
  transfer?: "account" | "model" | "listed";
};

/** A changed endpoint must be explicitly admitted again. A link can have several profiles. */
export function identity(s: TaskSettings, p: AgentProfile): string {
  if (!p.connection) return accountKey(p);
  const c = s.connections.find(x => x.id === p.connection);
  return JSON.stringify([p.connection, c?.baseUrl]);
}
export function accessFor(s: TaskSettings, dir: string): ProjectAccess {
  return (s.projects[projectKey(s.projects, dir)] ?? {}) as ProjectAccess;
}
export function permitted(s: TaskSettings, dir: string, p: AgentProfile): boolean {
  const keys = accessFor(s, dir).allowedAccounts;
  return !keys || keys.includes(identity(s, p));
}
export function nextAllowed(s: TaskSettings, dir: string, from: AgentProfile, accounts: Record<string, AccountState>,
  now: number, usable: (p: AgentProfile) => boolean, tried: ReadonlySet<string>, limit: boolean) {
  const local = settingsFor(s, projectKey(s.projects, dir));
  const policy = accessFor(s, dir);
  const model = (p: AgentProfile) => p.model || s.connections.find(c => c.id === p.connection)?.model;
  const available = (p: AgentProfile) => {
    if (!p.connection && local.aiAccounts?.some(a => accountKey(a) === accountKey(p) && !a.allowSwitch)) return false;
    const c = s.connections.find(x => x.id === p.connection);
    if (!permitted(s, dir, p) || tried.has(accountKey(p)) || !usable(p) || (c && paysPerCall(c) && p.auto !== true)) return false;
    if (policy.transfer === "model") return !!model(from) && model(from) === model(p) && from.agent !== p.agent;
    if (policy.transfer === "account") {
      if (!from.connection) return !c && p.agent === from.agent;
      const source = s.connections.find(x => x.id === from.connection);
      return !!source && !!c && new URL(source.baseUrl).origin === new URL(c.baseUrl).origin;
    }
    return true;
  };
  const effective = { ...local, policy: { ...local.policy, handoff: "auto" as const } };
  const same = limit && pickAccountSuccessor(effective, from, accounts, now, available, tried);
  const next = same || pickSuccessor(local, from, accounts, now, available);
  return next && { profile: next, remaining: accountUse(accounts[accountKey(next)], now) };
}
