import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkFile, findRelease, newer, readSums, signedSums } from "../electron/update-source";

const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const src = { repo: "me/fork", key: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64") };
const all = ["latest-mac.yml", "SHA256SUMS", "SHA256SUMS.sig"].map((name) => ({ name }));
const rel = (tag: string, o: object = {}): object => ({ tag_name: tag, name: tag, body: "notes", draft: false, assets: all, ...o });
const answer = (list: unknown, seen: string[] = []) => async (url: string, init?: RequestInit): Promise<Response> => { seen.push(`${url} ${JSON.stringify(init?.headers ?? {})}`); return new Response(JSON.stringify(list)); };

describe("updates from the own releases", () => {
  it("knows which version is newer", () => {
    expect(newer("0.40.2-beta.10", "0.40.2-beta.9")).toBe(true);
    expect(newer("0.40.2", "0.40.2-beta.99")).toBe(true);
    expect(newer("0.41.0-beta.1", "0.40.2")).toBe(true);
    for (const [a, b] of [["0.40.2-beta.9", "0.40.2-beta.9"], ["0.40.2-beta.8", "0.40.2-beta.9"], ["latest", "0.1.0"], ["../../x", "0.1.0"]]) expect(newer(a!, b!)).toBe(false);
  });
  it("takes the newest complete one of this repository, without any sign-in", async () => {
    const seen: string[] = [];
    const list = [rel("v9.9.9"), rel("workspace-0.40.2-beta.12", { assets: all.slice(1) }), rel("workspace-0.40.2-beta.13", { draft: true }), rel("workspace-0.40.2-beta.10"), rel("workspace-0.40.2-beta.11"), rel("workspace-1.0.0/../../evil")];
    expect(await findRelease(answer(list, seen), src, "0.40.2-beta.9", "latest-mac.yml")).toEqual({ version: "0.40.2-beta.11", base: "https://github.com/me/fork/releases/download/workspace-0.40.2-beta.11", name: "workspace-0.40.2-beta.11", notes: "notes" });
    expect(await findRelease(answer(list), src, "0.40.2-beta.11", "latest-mac.yml")).toBeNull();
    expect(seen[0]).toContain("https://api.github.com/repos/me/fork/releases");
    expect(seen[0]).not.toMatch(/authorization/i);
  });
  it("accepts only a file of this version from a list with the right signature", async () => {
    const hash = createHash("sha256").update("zip").digest("hex");
    const name = "Drift-Workspace-0.40.2-beta.10-mac-arm64.zip";
    const list = `${hash}  ${name}\n${hash}  Drift-Workspace-0.40.2-beta.1-mac-arm64.zip\n`;
    const sig = sign("sha256", Buffer.from(list), pair.privateKey).toString("base64");
    const sums = await signedSums(async (u) => new Response(u.endsWith(".sig") ? sig : list), src, { version: "0.40.2-beta.10", base: "https://x", name: "", notes: "" });
    expect(() => checkFile(sums, name, "0.40.2-beta.10", hash)).not.toThrow();
    expect(() => checkFile(sums, name, "0.40.2-beta.10", "0".repeat(64))).toThrow();
    expect(() => checkFile(sums, "Drift-Workspace-0.40.2-beta.1-mac-arm64.zip", "0.40.2-beta.10", hash)).toThrow();
    expect(() => readSums(list.replace(name, "other.zip"), sig, src.key)).toThrow(/signed/);
    const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    expect(() => readSums(list, sign("sha256", Buffer.from(list), other.privateKey).toString("base64"), src.key)).toThrow(/signed/);
  });
});
