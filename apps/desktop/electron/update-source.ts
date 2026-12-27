/**
 * New versions of a custom build from the releases of its own repository. No account and no token: the
 * repository is public. What is downloaded counts only when its checksum stands in a list signed with
 * the key of whoever hands the builds out; the address alone proves nothing.
 */
import { createPublicKey, verify } from "node:crypto";

export type ReleaseSource = { repo: string; key: string };
export type Found = { version: string; base: string; name: string; notes: string };
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Not "v…": that name starts the build of the original's Windows release. */
export const TAG = "workspace-";
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

/** Newer than, for the versions these builds have: x.y.z and x.y.z-beta.n. */
export function newer(a: string, b: string): boolean {
  const of = (v: string): number[] | null => { const m = VERSION.exec(v); return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])] : null; };
  const x = of(a);
  const y = of(b);
  if (!x || !y) return false;
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

/** The newest release that is newer than `current` and has what this system needs. */
export async function findRelease(fetch: Fetch, src: ReleaseSource, current: string, feed: string): Promise<Found | null> {
  const r = await fetch(`https://api.github.com/repos/${src.repo}/releases?per_page=30`, { headers: { accept: "application/vnd.github+json", "user-agent": "Drift" }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? "GitHub: too many requests, try again later" : `GitHub: HTTP ${r.status}`);
  const all = (await r.json()) as Array<{ tag_name?: unknown; name?: unknown; body?: unknown; draft?: unknown; assets?: Array<{ name?: unknown }> }>;
  let best: Found | null = null;
  for (const x of Array.isArray(all) ? all : []) {
    const tag = String(x.tag_name ?? "");
    const version = tag.startsWith(TAG) ? tag.slice(TAG.length) : "";
    const has = new Set((x.assets ?? []).map((a) => a.name));
    if (x.draft || !newer(version, best?.version ?? current) || ![feed, "SHA256SUMS", "SHA256SUMS.sig"].every((n) => has.has(n))) continue;
    best = { version, base: `https://github.com/${src.repo}/releases/download/${tag}`, name: String(x.name ?? ""), notes: String(x.body ?? "").slice(0, 20_000) };
  }
  return best;
}

/** File name → SHA-256, once the list is proven to be the publisher's. */
export function readSums(list: string, signature: string, key: string): Map<string, string> {
  const pub = createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" });
  if (!verify("sha256", Buffer.from(list, "utf8"), pub, Buffer.from(signature.trim(), "base64"))) throw new Error("The list of checksums is not signed by the publisher");
  return new Map([...list.matchAll(/^([0-9a-f]{64}) [ *](\S+)$/gm)].map((m) => [m[2]!, m[1]!]));
}
export async function signedSums(fetch: Fetch, src: ReleaseSource, at: Found): Promise<Map<string, string>> {
  const get = async (name: string): Promise<string> => {
    const r = await fetch(`${at.base}/${name}`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return r.text();
  };
  return readSums(await get("SHA256SUMS"), await get("SHA256SUMS.sig"), src.key);
}
/** An old file with a valid checksum under a new name of a release is still an old file. */
export function checkFile(sums: Map<string, string>, name: string, version: string, sha256: string): void {
  if (!name.includes(`-${version}-`) || sums.get(name) !== sha256) throw new Error("The update is not the file the publisher signed. Nothing was installed.");
}
