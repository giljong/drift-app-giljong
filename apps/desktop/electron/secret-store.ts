import { safeStorage } from "electron";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

type Crypt = Pick<typeof safeStorage, "isAsyncEncryptionAvailable" | "encryptStringAsync" | "decryptStringAsync">;
/** The system may ask the user before it opens its key store, and the user may say no. */
export type SecretState = "" | "waiting" | "refused";
const SLOW_MS = 1500;

/**
 * Keys and tokens, encrypted with the operating system's own key store. Without
 * one nothing is written: a key in a readable file would be worse than asking again.
 *
 * macOS asks before a new version of an app without a paid certificate may open what the version
 * before has stored. So nothing here blocks the app while that question is open, nothing is
 * opened when nothing is stored, and what cannot be read is kept, not replaced.
 */
export function createSecretStore(dir: () => string, onState: (s: SecretState) => void = () => undefined, crypt: Crypt = safeStorage) {
  const file = (name: string): string => path.join(dir(), `${name.replace(/[^\w-]/g, "_")}.bin`);
  const open = new Map<string, string>();
  let reading: Promise<void> | null = null;

  async function read(): Promise<void> {
    const names = existsSync(dir()) ? readdirSync(dir()).filter((f) => f.endsWith(".bin")) : [];
    if (!names.length) return;
    const slow = setTimeout(() => onState("waiting"), SLOW_MS);
    let refused = false;
    // One after the other: one question, not several at once.
    for (const f of names) {
      const at = path.join(dir(), f);
      try {
        const r = await crypt.decryptStringAsync(readFileSync(at));
        if (!open.has(at)) open.set(at, r.result);
      } catch {
        refused = true;
        // Without the key store the others would only ask again.
        if (!(await crypt.isAsyncEncryptionAvailable().catch(() => false))) break;
      }
    }
    clearTimeout(slow);
    onState(refused ? "refused" : "");
  }

  return {
    /** Reads what is stored. `get` knows it from then on. */
    ready: (): Promise<void> => (reading ??= read()),
    available: (): Promise<boolean> => crypt.isAsyncEncryptionAvailable().catch(() => false),
    has: (name: string): boolean => existsSync(file(name)),
    get: (name: string): string => open.get(file(name)) ?? "",
    /** Empty removes it. */
    async set(name: string, value: string): Promise<boolean> {
      const at = file(name);
      if (!value) {
        open.delete(at);
        rmSync(at, { force: true });
        return true;
      }
      let secret: Buffer;
      try {
        if (!(await crypt.isAsyncEncryptionAvailable())) return false;
        secret = await crypt.encryptStringAsync(value);
      } catch {
        return false;
      }
      mkdirSync(dir(), { recursive: true });
      writeFileSync(`${at}.tmp`, secret, { mode: 0o600 });
      renameSync(`${at}.tmp`, at);
      open.set(at, value);
      return true;
    },
  };
}

export type SecretStore = ReturnType<typeof createSecretStore>;
