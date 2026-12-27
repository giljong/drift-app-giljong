/**
 * Which build this is. The in-house build (electron-builder.beta.cjs) carries its own identity in
 * the packaged package.json, so it never shares data, windows or updates with the original Drift.
 */
import { app } from "electron";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanServerUrl } from "../src/shared/team-sync";
import { readExternalOff, type ExternalId } from "../src/shared/support";

export type Edition = {
  custom: boolean;
  name: string;
  appId: string;
  /** Folder of this app's data under the user's application data. */
  folder: string;
  updates: { kind: "github" } | { kind: "feed"; url: string } | { kind: "releases"; repo: string; key: string } | { kind: "manual" };
  /** Outside connections this build does not allow at all. */
  off: ExternalId[];
};

const ORIGINAL: Edition = { custom: false, name: "Drift", appId: "app.drift.desktop", folder: "Drift", updates: { kind: "github" }, off: [] };

export function readEdition(pkg: unknown): Edition {
  const d = (pkg as { drift?: Record<string, unknown> } | null)?.drift;
  if (!d || typeof d.appId !== "string" || typeof d.name !== "string") return ORIGINAL;
  // A custom build must never fall back to the original's releases, whatever is wrong with its address.
  const url = typeof d.updateUrl === "string" ? cleanServerUrl(d.updateUrl) : null;
  return {
    custom: true,
    name: d.name,
    appId: d.appId,
    folder: d.name,
    updates: url ? { kind: "feed", url } : typeof d.updateRepo === "string" && /^[\w.-]+\/[\w.-]+$/.test(d.updateRepo) && d.updateRepo !== "doob9p/drift-app" && typeof d.updateKey === "string" && d.updateKey ? { kind: "releases", repo: d.updateRepo, key: d.updateKey } : { kind: "manual" },
    off: readExternalOff(d.externalOff),
  };
}

function current(): Edition {
  try {
    return readEdition(JSON.parse(readFileSync(path.join(app.getAppPath(), "package.json"), "utf8")));
  } catch {
    return ORIGINAL;
  }
}

export const edition = current();

/** Where the original Drift keeps its data, seen from a custom build. */
export const originalDataDir = (): string | null => (edition.custom ? path.join(app.getPath("appData"), ORIGINAL.folder, "drift") : null);
