import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

export const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");
export const newToken = (prefix: string): string => `${prefix}_${randomBytes(32).toString("base64url")}`;
/** A code a person may have to type: no letters that look alike. */
export function newCode(): string {
  const abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 4 }, () => Array.from(randomBytes(5), (b) => abc[b % abc.length]).join("")).join("-");
}
export const codeHash = (code: string): string => sha256(code.toUpperCase().replace(/[^A-Z0-9]/g, ""));

const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const derive = (password: string, salt: Buffer): Promise<Buffer> =>
  new Promise((ok, no) => scrypt(password.normalize("NFC"), salt, 32, COST, (e, k) => (e ? no(e) : ok(k))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${(await derive(password, salt)).toString("base64")}`;
}
/** Takes as long for an unknown account as for a wrong password. */
export async function checkPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [, salt = "", hash = ""] = (stored ?? "").split("$");
  const want = Buffer.from(hash, "base64");
  const got = await derive(password, Buffer.from(salt, "base64"));
  return want.length === got.length && timingSafeEqual(want, got);
}
