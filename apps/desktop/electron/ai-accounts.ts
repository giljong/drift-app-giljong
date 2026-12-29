import { randomUUID } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LOGIN_OVERRIDES } from "../src/shared/ai-accounts";
import type { AccountReply, AccountRequest, LoginProgress } from "../src/shared/ai-accounts";
import { accountKey, EMAIL_RE, type AgentProfile, type AiAccount, type TaskAgent } from "../src/shared/task-core";
import type { CodexAccount } from "./codex-account";
import { answerOf, loginStatus } from "./support/health";

type Agent = AiAccount["agent"];
type Deps = {
  dataDir: string;
  find: (agent: Agent) => string | null;
  env: () => NodeJS.ProcessEnv;
  registered: () => AiAccount[];
  run?: typeof answerOf;
  make?: typeof makeHome;
  openLogin?: (url: string) => Promise<void>;
  exists?: (dir: string) => Promise<boolean>;
  /** What `codex login status` does not say: address, plan and what is left. */
  codex?: (cli: string, env: NodeJS.ProcessEnv, signal: AbortSignal) => Promise<CodexAccount>;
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
    if (typeof data.email === "string" && EMAIL_RE.test(data.email)) reply.email = data.email;
    if (typeof data.subscriptionType === "string" && /^(free|pro|max|team|enterprise|premium|organization)$/i.test(data.subscriptionType))
      reply.plan = data.subscriptionType;
    // A key or a cloud contract instead of a plan: every call is billed.
    else if (typeof data.authMethod === "string" && !/^(claude\.ai|oauth_token|none)$/i.test(data.authMethod)) reply.metered = true;
  } catch { /* Older versions may mix diagnostics into the status. */ }
  return reply;
}

export function accountEnv(base: NodeJS.ProcessEnv, agent: Agent, dir?: string) {
  const env = { ...base };
  const key = agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  for (const k of Object.keys(env)) {
    // Windows ignores case in environment variable names.
    if ((dir && k.toUpperCase() === key) || /^(DRIFT_|CLAUDECODE$)/i.test(k) || LOGIN_OVERRIDES.includes(k.toUpperCase())) delete env[k];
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

/** The same person on the same plan. One address may stand for a personal and a company plan: those are two accounts. */
const isKnown = (agent: Agent, who: AccountReply, rows: AiAccount[]): boolean => Boolean(who.email) &&
  rows.some(a => a.agent === agent && a.email?.toLowerCase() === who.email!.toLowerCase() && a.plan === who.plan);

export function createAiAccounts(deps: Deps) {
  let active: AbortController | undefined;
  let activeAttempt: string | undefined;
  let login: { attempt: string; url?: string; opening?: boolean; submit?: (value: string) => boolean } | undefined;
  const run = deps.run ?? answerOf;
  const exists = deps.exists ?? (async (dir: string) => (await stat(dir)).isDirectory());
  async function request(input: AccountRequest, progress?: (p: LoginProgress) => void): Promise<AccountReply> {
    if (input?.action === "browser" || input?.action === "code") {
      if (!login || login.attempt !== input.attempt || active?.signal.aborted) return { state: "failed" };
      if (input.action === "browser" && login.url && deps.openLogin) {
        const current = login;
        if (current.opening) return { state: "busy" };
        current.opening = true;
        try { await deps.openLogin(login.url); return { state: login === current && !active?.signal.aborted ? "waiting" : "failed" }; }
        catch { return { state: "failed" }; }
        finally { current.opening = false; }
      }
      if (input.action === "code" && login.submit && typeof input.code === "string" && /^[A-Za-z0-9._~#+=/%-]{4,2048}$/.test(input.code)) {
        const submit = login.submit;
        if (submit(input.code)) { login.submit = undefined; return { state: "waiting" }; }
      }
      return { state: "failed" };
    }
    if (input?.action === "cancel") {
      if (input.attempt !== activeAttempt) return { state: "failed" };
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
    if (action !== "status") { active = controller; activeAttempt = input.attempt; }
    const { signal } = controller;
    const show = (phase: LoginProgress["phase"]) => {
      if (input.attempt && active === controller && !signal.aborted)
        progress?.({ attempt: input.attempt, phase, browser: !!login?.url });
    };
    let reason: AccountReply["reason"] = "folder";
    let retryDir: string | undefined;
    const cancelled = (): AccountReply => ({ state: "cancelled", ...(retryDir ? { configDir: retryDir } : {}) });
    try {
      const cli = deps.find(agent);
      if (!cli) return { state: "missing" };
      show("prepare");
      let dir = configDir?.replace(/^~(?=[\\/]|$)/, os.homedir());
      if (action !== "create" && configDir && !deps.registered().some(a => a.agent === agent && a.configDir === configDir)) return failed;
      if (action === "create" && !dir) {
        dir = path.join(deps.dataDir, "ai-accounts", agent, randomUUID());
        if (dir.length > 500) return failed;
        await (deps.make ?? makeHome)(dir);
        retryDir = dir;
      } else if (dir) {
        if (action === "create" && !path.isAbsolute(dir)) return { ...failed, reason: "folder" };
        if (!path.isAbsolute(dir)) dir = path.resolve(dir);
        if (!await exists(dir)) return { ...failed, reason: "folder" };
      }
      if (signal.aborted) return cancelled();
      const base = deps.env();
      if (action === "logout" || action === "login" || (action === "create" && configDir)) {
        const key = agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
        const inherited = Object.entries(base).find(([k]) => k === key || (process.platform === "win32" && k.toUpperCase() === key))?.[1];
        const defaultDir = inherited || path.join(os.homedir(), agent === "claude" ? ".claude" : ".codex");
        const canonical = async (folder: string) => {
          const full = path.resolve(folder.replace(/^~(?=[\\/]|$)/, os.homedir()));
          try { return await realpath(full); } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return full;
            throw error;
          }
        };
        const others = deps.registered().filter(a => a.agent === agent && a.configDir && (action === "create" || a.configDir !== configDir));
        const folders = others.map(a => a.configDir!);
        // The default card has no explicit path. Compare it only against the other cards.
        if (dir) folders.push(defaultDir);
        if (folders.length) {
          const selected = await canonical(dir || defaultDir);
          for (const folder of folders) {
            if (path.relative(selected, await canonical(folder)) === "") return { ...failed, reason: "duplicate" };
          }
        }
        retryDir = dir;
      }
      const env = accountEnv(base, agent, dir);
      reason = "verifyFailed";
      const status = async () => {
        const reply = publicStatus(agent, await run(cli, agent === "claude" ? ["auth", "status"] : ["login", "status"], env, 12000, signal));
        return agent === "codex" && reply.state === "in" && deps.codex ? { ...reply, ...await deps.codex(cli, env, signal) } : reply;
      };
      if (action === "status") return await status();
      const finish = (reply: AccountReply): AccountReply => signal.aborted ? cancelled() :
        action === "create" ? { ...reply, configDir: dir } : reply;
      if ((action === "create" && configDir) || (action === "login" && input.reauthenticate !== true)) {
        show("verify");
        const prior = await status();
        if (prior.state !== "out" || signal.aborted) return finish(prior);
      }
      if (signal.aborted) return cancelled();
      const verb = action === "logout" ? "logout" : "login";
      const args = agent === "claude" ? ["auth", verb] : [verb];
      // Only Main sees CLI output and OAuth URLs. Never persist them or forward them to the renderer.
      let tail = "";
      if (verb === "login" && input.attempt) login = { attempt: input.attempt };
      reason = "loginFailed";
      show(verb === "login" ? "wait" : "verify");
      const interact = (chunk: string, write: (value: string) => boolean) => {
        if (!login || active !== controller || signal.aborted) return;
        const hadUrl = !!login.url;
        tail = (tail + chunk).slice(-8192).replace(/\x1b\[[0-9;]*m/g, "");
        for (const match of tail.matchAll(/https:\/\/[^\s<>"'\x1b]+/g)) {
          try {
            const url = new URL(match[0]);
            const trusted = agent === "codex" ? ["https://auth.openai.com"] :
              ["https://claude.ai", "https://console.anthropic.com", "https://platform.claude.com"];
            if (trusted.includes(url.origin) && !url.username && !url.password && /^\/(oauth\/)?authorize$/.test(url.pathname) && url.searchParams.has("client_id") && url.searchParams.has("state")) login.url = url.href;
          } catch { /* Partial output. */ }
        }
        if (agent === "claude" && /\b(?:paste|enter)\s+(?:(?:the|your|one-time|authorization|authentication|login|verification|auth)\s+)*code\b/i.test(tail)) {
          login.submit = write;
          tail = "";
          show("needCode");
        } else if (!hadUrl && login.url) show(login.submit ? "needCode" : "wait");
      };
      const result = await run(cli, args, env, verb === "login" ? 300000 : 20000, signal, false, login && verb === "login" ? interact : undefined);
      if (active === controller) login = undefined;
      if (signal.aborted || result.code !== 0) return finish({ ...failed, reason: result.code === null ? "interrupted" : "loginFailed" });
      reason = "verifyFailed";
      show("verify");
      const verified = await status();
      const fresh = !configDir && (action === "create" || (action === "login" && !deps.registered().some(a => a.agent === agent && !a.configDir && a.seen)));
      if (fresh && verified.state === "in" && isKnown(agent, verified, deps.registered())) {
        // Signed in to an account that is here already: nothing of this second sign-in stays behind.
        await run(cli, agent === "claude" ? ["auth", "logout"] : ["logout"], env, 20000, undefined, false);
        return { ...failed, reason: "sameAccount", email: verified.email };
      }
      return finish(verified.state === (verb === "login" ? "in" : "out") ? verified : { ...failed, reason });
    } catch {
      return signal.aborted ? cancelled() : { ...failed, reason, ...(retryDir ? { configDir: retryDir } : {}) };
    } finally {
      if (active === controller) { active = undefined; activeAttempt = undefined; login = undefined; }
    }
  }
  return { request, stop: () => active?.abort() };
}
