import { safeStorage } from "electron";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Keys and tokens, encrypted with the operating system's own key store. Without
 * one nothing is written: a key in a readable file would be worse than asking again.
 */
export function createSecretStore(dir: () => string) {
  const file = (name: string): string => path.join(dir(), `${name.replace(/[^\w-]/g, "_")}.bin`);
  return {
    available: (): boolean => safeStorage.isEncryptionAvailable(),
    has: (name: string): boolean => existsSync(file(name)),
    get(name: string): string {
      try {
        return safeStorage.decryptString(readFileSync(file(name)));
      } catch {
        return "";
      }
    },
    /** Empty removes it. */
    set(name: string, value: string): boolean {
      if (!value) {
        rmSync(file(name), { force: true });
        return true;
      }
      if (!safeStorage.isEncryptionAvailable()) return false;
      mkdirSync(dir(), { recursive: true });
      const tmp = `${file(name)}.tmp`;
      writeFileSync(tmp, safeStorage.encryptString(value), { mode: 0o600 });
      renameSync(tmp, file(name));
      return true;
    },
  };
}

export type SecretStore = ReturnType<typeof createSecretStore>;
