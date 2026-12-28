import { randomUUID } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AccountReply, AccountRequest } from "../src/shared/ai-accounts";
import { accountKey, type AgentProfile, type AiAccount, type TaskAgent } from "../src/shared/task-core";
import { answerOf, loginStatus } from "./support/health";

type Agent = AiAccount["agent"];
type Deps = {
  dataDir: string;
  find: (agent: Agent) => string | null;
  env: () => NodeJS.ProcessEnv;
  registered: () => AiAccount[];
  run?: typeof answerOf;
  make?: typeof makeHome;
  exists?: (dir: string) => Promise<boolean>;
};

async function makeHome(dir: string) {
  await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
}

function publicStatus(agent: Agent, result: Awaited<ReturnType<typeof answerOf>>): AccountReply {
  const state = loginStatus(agent, result);
  if (state === "unknown" && result.code !== 0) return { state: "failed" };
  const reply: AccountReply = { state };
  if (agent !== "claude" || state !== "in") return reply;
  try {
    const data = JSON.parse(result.text);
    if (typeof data.email === "string" && /^[^\s@<>]{1,64}@[a-z0-9.-]{1,190}$/i.test(data.email)) reply.email = data.email;
    if (typeof data.subscriptionType === "string" && /^(free|pro|max|team|enterprise|premium|organization)$/i.test(data.subscriptionType))
      reply.plan = data.subscriptionType;
  } catch { /* Older versions may mix diagnostics into the status. */ }
  return reply;
}

export function accountEnv(base: NodeJS.ProcessEnv, agent: Agent, dir?: string) {
  const env = { ...base };
  const key = agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  for (const k of Object.keys(env)) {
    // Windows ignores case in environment variable names.
    if ((dir && k.toUpperCase() === key) || /^(DRIFT_|CLAUDECODE$|CLAUDE_CODE_OAUTH_TOKEN$|ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL)$|OPENAI_(API_KEY|BASE_URL)$|CODEX_API_KEY$)/i.test(k)) delete env[k];
  }
  if (dir) env[key] = path.resolve(dir.replace(/^~(?=[\\/]|$)/, os.homedir()));
  return env;
}

/** Share probes across models, but never across CLI homes. A late probe must not undo a relogin. */
export function loginChecks(probe: (agent: TaskAgent, dir?: string) => Promise<boolean>, changed: () => void) {
  const cache = new Map<string, { at: number; out: boolean; done: Promise<void> }>();
  const local = (p: AgentProfile) => !p.connection && !p.command && p.runtime.kind === "local" &&
    (!p.configDir || p.agent === "claude" || p.agent === "codex");
  const isOut = (p: AgentProfile) => local(p) && cache.get(accountKey(p))?.out === true;
  async function check(profiles: AgentProfile[], age = 30_000) {
    const work = new Map<string, Promise<void>>();
    for (const p of profiles) {
      if (!local(p)) continue;
      const key = accountKey(p);
      if (work.has(key)) continue;
      const prior = cache.get(key);
      if (prior && Date.now() - prior.at < age) {
        work.set(key, prior.done);
        continue;
      }
      const entry = { at: Date.now(), out: prior?.out ?? false, done: Promise.resolve() };
      cache.set(key, entry);
      entry.done = probe(p.agent, p.configDir).then(out => {
        if (cache.get(key) !== entry || out === entry.out) return;
        entry.out = out;
        changed();
      }, () => { /* a failed probe is not a sign-in */ });
      work.set(key, entry.done);
    }
    await Promise.all(work.values());
  }
  return { check, isOut };
}

export function createAiAccounts(deps: Deps) {
  let active: AbortController | undefined;
  const run = deps.run ?? answerOf;
  const exists = deps.exists ?? (async (dir: string) => (await stat(dir)).isDirectory());
  async function request(input: AccountRequest): Promise<AccountReply> {
    if (input?.action === "cancel") {
      active?.abort();
      return { state: "cancelled" };
    }
    const failed: AccountReply = { state: "failed" };
    if (!input || !["status", "create", "login", "logout"].includes(input.action)) return failed;
    const { agent, action, configDir } = input;
    if (agent !== "claude" && agent !== "codex") return failed;
    if (configDir !== undefined && (typeof configDir !== "string" || !configDir.trim() || configDir.length > 500 || /[\x00-\x1f]/.test(configDir))) return failed;
    if (active && action !== "status") return { state: "busy" };
    const controller = new AbortController();
    if (action !== "status") active = controller;
    const { signal } = controller;
    let retryDir: string | undefined;
    const cancelled = (): AccountReply => ({ state: "cancelled", ...(retryDir ? { configDir: retryDir } : {}) });
    try {
      const cli = deps.find(agent);
      if (!cli) return { state: "missing" };
      let dir = configDir?.replace(/^~(?=[\\/]|$)/, os.homedir());
      if (action !== "create" && configDir && !deps.registered().some(a => a.agent === agent && a.configDir === configDir)) return failed;
      if (action === "create" && !dir) {
        dir = path.join(deps.dataDir, "ai-accounts", agent, randomUUID());
        if (dir.length > 500) return failed;
        await (deps.make ?? makeHome)(dir);
        retryDir = dir;
      } else if (dir) {
        if (action === "create" && !path.isAbsolute(dir)) return failed;
        if (!path.isAbsolute(dir)) dir = path.resolve(dir);
        if (!await exists(dir)) return failed;
      }
      if (signal.aborted) return cancelled();
      const base = deps.env();
      if (action === "create" && configDir && dir) {
        const key = agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
        const inherited = Object.entries(base).find(([k]) => k === key || (process.platform === "win32" && k.toUpperCase() === key))?.[1];
        const defaultDir = inherited || path.join(os.homedir(), agent === "claude" ? ".claude" : ".codex");
        const selected = dir;
        const same = (other: string) => path.relative(selected, other.replace(/^~(?=[\\/]|$)/, os.homedir())) === "";
        if (same(defaultDir) || deps.registered().some(a => a.agent === agent && a.configDir && same(a.configDir))) return failed;
        retryDir = dir;
      }
      const env = accountEnv(base, agent, dir);
      const status = async () => publicStatus(agent, await run(cli, agent === "claude" ? ["auth", "status"] : ["login", "status"], env, 12000, signal));
      if (action === "status") return await status();
      const finish = (reply: AccountReply): AccountReply => signal.aborted ? cancelled() :
        action === "create" ? { ...reply, configDir: dir } : reply;
      if ((action === "create" && configDir) || (action === "login" && input.reauthenticate !== true)) {
        const prior = await status();
        if (prior.state !== "out" || signal.aborted) return finish(prior);
      }
      if (signal.aborted) return cancelled();
      const verb = action === "logout" ? "logout" : "login";
      const args = agent === "claude" ? ["auth", verb] : [verb];
      const result = await run(cli, args, env, verb === "login" ? 300000 : 20000, signal, false);
      if (signal.aborted || result.code !== 0) return finish(failed);
      const verified = await status();
      return finish(verified.state === (verb === "login" ? "in" : "out") ? verified : failed);
    } catch {
      return signal.aborted ? cancelled() : { ...failed, ...(retryDir ? { configDir: retryDir } : {}) };
    } finally {
      if (active === controller) active = undefined;
    }
  }
  return { request, stop: () => active?.abort() };
}
