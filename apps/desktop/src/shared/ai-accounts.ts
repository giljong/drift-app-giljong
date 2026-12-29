import { accountKey, accountUse, aiAccountsOf, type AccountState, type AgentProfile, type AiAccount, type TaskSettings } from "./task-core.js";

export const LOGIN_OVERRIDES = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY"];

export type LoginProgress = { attempt: string; phase: "prepare" | "wait" | "needCode" | "verify"; browser: boolean };
export type AccountRequest = { action: "cancel"; attempt?: string } | { action: "browser"; attempt: string } | { action: "code"; attempt: string; code: string } | {
  action: "status" | "login" | "logout" | "create";
  /** 로그인된 카드에서 사용자가 직접 재로그인을 선택한 경우에만 설정한다. */
  reauthenticate?: boolean;
  attempt?: string;
  agent: AiAccount["agent"];
  configDir?: string;
};
export type AccountReply = {
  reason?: "folder" | "duplicate" | "sameAccount" | "interrupted" | "loginFailed" | "verifyFailed";
  state: "in" | "out" | "unknown" | "missing" | "failed" | "cancelled" | "busy" | "waiting";
  configDir?: string;
  email?: string;
  plan?: string;
  /** Billed for what is used, not a plan. */
  metered?: true;
  /** What is left of the plan, when the tool says it. */
  windows?: NonNullable<AccountState["windows"]>;
};

export function preferredHome(s: TaskSettings, agent: string) {
  const configDir = aiAccountsOf(s).find(a => a.agent === agent && a.preferred)?.configDir;
  return configDir ? { configDir } : {};
}

/** Pass effective project/task policy and all account keys attempted in this handoff chain. */
export function pickAccountSuccessor(
  settings: TaskSettings, from: AgentProfile, accounts: Record<string, AccountState>, now: number,
  usable: (profile: AgentProfile) => boolean, tried: ReadonlySet<string>
): AgentProfile | undefined {
  if (settings.policy.handoff !== "auto" || from.connection || from.command || from.runtime.kind !== "local") return;
  for (const a of aiAccountsOf(settings).filter(a => a.agent === from.agent && a.allowSwitch).sort((a, b) => a.priority - b.priority)) {
    const key = accountKey(a);
    if (key === accountKey(from) || tried.has(key) || accountUse(accounts[key], now).state === "out") continue;
    const choices = settings.profiles.filter(p => !p.connection && !p.command && p.runtime.kind === "local" &&
      p.auto !== false && accountKey(p) === key && usable(p));
    if (choices.length) return choices.find(p => p.model === from.model) ?? choices[0];
  }
}
