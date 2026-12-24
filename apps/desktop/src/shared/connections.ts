/**
 * AI services the user connects with their own endpoint and key. A connection is not an agent of
 * its own: Claude Code runs Anthropic-compatible services and Codex runs Responses-compatible
 * ones, so tools, file access, permissions, resuming and results work as with any other AI.
 */
import type { TaskAgent, TokenCount } from "./task-core";

export type ConnectionApi = "anthropic" | "responses";
export type ConnectionAuth = "bearer" | "x-api-key" | "none";
export const CONNECTION_APIS: readonly ConnectionApi[] = ["anthropic", "responses"];
export const CONNECTION_AUTHS: readonly ConnectionAuth[] = ["bearer", "x-api-key", "none"];
export const EFFORTS = ["low", "medium", "high", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** USD per million tokens, as the user or a preset gave them. */
export type Prices = { input: number; cacheRead: number; output: number };

export type ConnectionCheck = {
  at: number;
  /** Asked with this address and model; a later change makes the check stale. */
  of: string;
  /** `null`: not asked because an earlier step failed. */
  reply: boolean;
  stream: boolean | null;
  tools: boolean | null;
  images: boolean | null;
  ms: number;
  models?: string[];
  error?: string;
};

export type Connection = {
  id: string;
  label: string;
  api: ConnectionApi;
  baseUrl: string;
  auth: ConnectionAuth;
  model: string;
  /** For the CLI's small helper calls. Empty: the main model. */
  smallModel?: string;
  effort?: Effort;
  contextTokens?: number;
  prices?: Prices;
  /** The relay stops sending when this month's cost reaches it. Needs prices. */
  monthlyUsd?: number;
  check?: ConnectionCheck;
};

export type ConnectionPreset = Omit<Connection, "id" | "check"> & { preset: string; note: "deepseek" | "openrouter" | "ollama" | "custom" };

/** Addresses from each service's own Claude Code / Codex documentation. */
export const CONNECTION_PRESETS: readonly ConnectionPreset[] = [
  {
    preset: "deepseek",
    note: "deepseek",
    label: "DeepSeek",
    api: "anthropic",
    baseUrl: "https://api.deepseek.com/anthropic",
    auth: "bearer",
    model: "deepseek-flash[1m]",
    smallModel: "deepseek-flash",
    effort: "max",
    contextTokens: 1_000_000,
    // Peak prices: an estimate that never shows less than the bill.
    prices: { input: 0.3, cacheRead: 0.006, output: 1.2 },
  },
  { preset: "openrouter", note: "openrouter", label: "OpenRouter", api: "anthropic", baseUrl: "https://openrouter.ai/api", auth: "bearer", model: "" },
  { preset: "ollama", note: "ollama", label: "Ollama", api: "anthropic", baseUrl: "http://localhost:11434", auth: "none", model: "" },
  { preset: "custom", note: "custom", label: "", api: "anthropic", baseUrl: "", auth: "bearer", model: "" },
];

export const agentOf = (api: ConnectionApi): TaskAgent => (api === "anthropic" ? "claude" : "codex");

/** On this computer or a private network: nothing leaves, and plain http is acceptable. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^f[cd][0-9a-f]{2}:/.test(h)) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/** The address the paths of `api` are added to, or null when a key must not be sent there. */
export function cleanBaseUrl(raw: unknown, api: ConnectionApi = "anthropic"): string | null {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isPrivateHost(u.hostname))) return null;
  // People paste the full address of a call as often as its base.
  return `${u.origin}${u.pathname}`.replace(/\/+$/, "").replace(api === "anthropic" ? /\/v1(\/messages)?$/ : /\/responses$/, "");
}

const MODEL_RE = /^[\w.:\-[\]/@]{1,120}$/;
const text = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const amount = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e9 ? v : undefined);

export function normalizeConnections(raw: unknown): Connection[] {
  const out: Connection[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const x = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const id = text(x.id, 40);
    const api = CONNECTION_APIS.find((a) => a === x.api) ?? "anthropic";
    const baseUrl = cleanBaseUrl(x.baseUrl, api);
    if (!/^[\w-]+$/.test(id) || !baseUrl || out.some((c) => c.id === id)) continue;
    const model = text(x.model, 120);
    const small = text(x.smallModel, 120);
    const p = (x.prices && typeof x.prices === "object" ? x.prices : {}) as Record<string, unknown>;
    const [input, output] = [amount(p.input), amount(p.output)];
    const limit = amount(x.monthlyUsd);
    const c: Connection = {
      id,
      label: text(x.label, 60) || new URL(baseUrl).hostname,
      api,
      baseUrl,
      auth: CONNECTION_AUTHS.find((a) => a === x.auth) ?? "bearer",
      model: MODEL_RE.test(model) ? model : "",
      ...(MODEL_RE.test(small) ? { smallModel: small } : {}),
      ...(EFFORTS.some((e) => e === x.effort) ? { effort: x.effort as Effort } : {}),
      ...(amount(x.contextTokens) ? { contextTokens: Math.floor(x.contextTokens as number) } : {}),
      ...(input !== undefined && output !== undefined ? { prices: { input, cacheRead: amount(p.cacheRead) ?? input, output } } : {}),
      ...(limit ? { monthlyUsd: limit } : {}),
    };
    const check = x.check as ConnectionCheck | undefined;
    // Results for another address or model say nothing about this one.
    if (check && typeof check === "object" && check.of === checkKey(c)) c.check = check;
    out.push(c);
  }
  return out;
}

export const checkKey = (c: Pick<Connection, "api" | "baseUrl" | "model" | "auth">): string => [c.api, c.baseUrl, c.auth, c.model].join("|");

export type ConnectionState = "ready" | "no_model" | "no_key" | "unchecked" | "failed" | "no_tools";

/** Only a service that really called a tool can work as an agent. */
export function connectionState(c: Connection, hasKey: boolean): ConnectionState {
  if (!c.model) return "no_model";
  if (c.auth !== "none" && !hasKey) return "no_key";
  if (!c.check) return "unchecked";
  if (!c.check.reply || c.check.stream === false) return "failed";
  return c.check.tools ? "ready" : "no_tools";
}

/** Every call costs money: the user has to allow automatic use. */
export const paysPerCall = (c: Connection): boolean => !(c.auth === "none" || isPrivateHost(new URL(c.baseUrl).hostname));

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** Tokens in one event or body of either API. Later events of a call carry running totals, so the largest counts. */
export function readUsage(raw: unknown, before: TokenCount): TokenCount {
  const o = rec(raw);
  const u = rec(o.usage ?? rec(o.message).usage ?? rec(o.response).usage);
  const cached = count(rec(u.input_tokens_details).cached_tokens);
  const max = Math.max;
  return {
    input: max(before.input, count(u.input_tokens) - cached),
    output: max(before.output, count(u.output_tokens)),
    cacheRead: max(before.cacheRead, count(u.cache_read_input_tokens), cached),
    cacheWrite: max(before.cacheWrite, count(u.cache_creation_input_tokens)),
  };
}

export const costUsd = (n: TokenCount, p: Prices): number => ((n.input + n.cacheWrite) * p.input + n.cacheRead * p.cacheRead + n.output * p.output) / 1_000_000;
