import type { Issue, IssueComment, IssueConnection, IssueDetail, IssueProject, IssueState } from "../../src/shared/issues";
import type { Http } from "./http";
import type { Mcp } from "./mcp";
import type { Hint } from "./oauth";

/** What was found out when signing in. */
export type Me = { account: { id: string; name: string }; mayWrite?: boolean; expiresAt?: number; space?: { id: string; name: string }; /** Address of the workspace, where a service has one for each. */ site?: string; lacks?: string[] };
export type Found = Omit<Issue, "connectionId">;
export type Page = { issues: Found[]; next?: string };
export type ListQuery = { project?: IssueProject; open: boolean; text: string; cursor?: string };
export type Detail = Omit<IssueDetail, "connectionId">;

/**
 * What every service can be asked. One file per service holds its addresses and its words; order, repeats, limits
 * and what may be written are the same for all and are in service.ts.
 */
export type Adapter = {
  me: () => Promise<Me>;
  projects: (text: string) => Promise<IssueProject[]>;
  /** Without a project: what is assigned to the user. */
  list: (q: ListQuery) => Promise<Page>;
  /** Only what a list would say, to see cheaply whether something changed. */
  head: (at: string) => Promise<Found>;
  detail: (at: string) => Promise<Detail>;
  /** States an issue of the project can be in. */
  states: (project: IssueProject) => Promise<IssueState[]>;
  setState: (at: string, state: string, project: IssueProject) => Promise<void>;
  comment: (at: string, text: string) => Promise<void>;
  /** The latest comments, to see whether one is there already. */
  comments: (at: string) => Promise<IssueComment[]>;
  file: (at: string, id: string, max: number) => Promise<Buffer>;
};
export type AdapterInput = { http: Http; site: string; connection: Pick<IssueConnection, "account" | "own" | "email"> };
/** `granted`: the permissions the service said it gave. `hint`: who signed in, when only that answer tells. */
export type McpInput = { mcp: Mcp; site: string; connection: Pick<IssueConnection, "account" | "space" | "dm">; granted: () => string; hint?: Hint; /** For files the service keeps elsewhere. Without a token. */ http: Http };

export const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const arr = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.map(rec) : []);
export const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
export const time = (v: unknown): number => Date.parse(str(v)) || 0;
/** A part an issue can do without: missing rights for it, or a plan without it, must not hide the rest. */
export async function part<T>(name: string, missing: string[], none: T, get: () => Promise<T>): Promise<T> {
  try {
    return await get();
  } catch (err) {
    if (["auth", "limit", "network", "tls"].includes((err as { code?: string }).code ?? "")) throw err;
    missing.push(name);
    return none;
  }
}

/**
 * Words to look for inside one project. A search language would let them name another project, so none of it is left:
 * these words may come from an AI that has read what strangers wrote.
 */
export const plainWords = (text: string): string =>
  text.replace(/[^\p{L}\p{N}\p{M}\s_.\/%+$-]/gu, " ").split(/\s+/).map((w) => w.replace(/^[-+]+/, "")).filter((w) => w && !/^(AND|OR|NOT)$/.test(w)).join(" ");

/** The list in a tool's answer: itself, or under one of the names servers put it. */
export function rows(v: unknown, ...names: string[]): Array<Record<string, unknown>> {
  if (Array.isArray(v)) return arr(v);
  for (const k of [...names, "data", "results", "items"]) {
    const x = rec(v)[k];
    if (Array.isArray(x)) return arr(x);
    if (x && typeof x === "object" && k === "data") return rows(x, ...names);
  }
  return [];
}
/** The one thing in a tool's answer, whether or not it is wrapped. */
export function thing(v: unknown, ...names: string[]): Record<string, unknown> {
  for (const k of [...names, "data"]) if (rec(v)[k] && typeof rec(v)[k] === "object" && !Array.isArray(rec(v)[k])) return rec(rec(v)[k]);
  return rec(v);
}
/** Which of the tools this adapter knows the server does not offer; named after what is missing without them. */
export async function lacking(mcp: Mcp, needs: Record<string, string[]>): Promise<string[]> {
  const there = await mcp.offered();
  return Object.entries(needs).filter(([, tools]) => !tools.some((t) => there.has(t))).map(([what]) => what);
}
