import type { Issue, IssueComment, IssueConnection, IssueDetail, IssueProject, IssueState } from "../../src/shared/issues";
import type { Http } from "./http";

/** What was found out when signing in. */
export type Me = { account: { id: string; name: string }; mayWrite?: boolean; expiresAt?: number };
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
