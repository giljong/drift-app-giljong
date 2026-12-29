import { accountKey, accountUse, pickSuccessor, projectKey, settingsFor, type AccountState, type AgentProfile, type HandoffMode, type TaskSettings } from "./task-core";
import { accountSuccessor, mayChangeAccount, onAccount, type Service } from "./account-policy";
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
/**
 * Who goes on with a task. `mode`: what the task does at a limit. Another account of the same service follows the
 * switch of that service; another AI only ever comes with "hand over".
 */
export function nextAllowed(s: TaskSettings, dir: string, from: AgentProfile, accounts: Record<string, AccountState>,
  now: number, usable: (p: AgentProfile) => boolean, tried: ReadonlySet<string>, limit: boolean, mode: HandoffMode = "auto") {
  const own = projectKey(s.projects, dir);
  const local = settingsFor(s, own);
  const plan = local.accountSwitch?.[from.agent as Service];
  const policy = accessFor(s, dir);
  const model = (p: AgentProfile) => p.model || s.connections.find(c => c.id === p.connection)?.model;
  const available = (p: AgentProfile) => {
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
  const listed = (p: AgentProfile) => available(p) &&
    (Boolean(p.connection) || !local.aiAccounts?.some(a => accountKey(a) === accountKey(p) && !a.allowSwitch)) &&
    // Switched off for the service: the list of other AIs is no way around it.
    !(plan && !plan.on && onAccount(p) && p.agent === from.agent);
  const same = !limit || !mayChangeAccount(s, own, from.agent, mode) ? undefined
    : plan ? accountSuccessor(local, from, accounts, now, available, tried)
    : pickAccountSuccessor({ ...local, policy: { ...local.policy, handoff: "auto" as const } }, from, accounts, now, listed, tried);
  const next = same || (mode === "auto" ? pickSuccessor(local, from, accounts, now, p => Boolean(listed(p))) : undefined);
  return next && { profile: next, remaining: accountUse(accounts[accountKey(next)], now) };
}
