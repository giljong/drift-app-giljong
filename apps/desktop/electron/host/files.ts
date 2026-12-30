/** Files a connected Drift sends to this host and gets from it. */
import path from "node:path";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import type { HostCore } from "./core";
import type { HostExtras } from "./server";
import { createTransfers } from "./transfers";
import { foreignDisk } from "./system";

const MAX_FILE = 1024 * 1024 * 1024;

export function hostFiles(deps: { dataDir: string; core: Pick<HostCore, "service"> }) {
  const transfers = createTransfers(path.join(deps.dataDir, "incoming"), MAX_FILE);
  const channels: HostExtras = {
    "host:file-begin": (a) => transfers.begin((a as { name?: unknown })?.name, (a as { size?: unknown })?.size),
    "host:file-piece": (a) => transfers.piece(String((a as { id?: unknown })?.id), (a as { data?: unknown })?.data),
    "host:file-end": (a) => transfers.end(String((a as { id?: unknown })?.id), (a as { sha256?: unknown })?.sha256),
    "host:file-read": (a) => transfers.read(String((a as { id?: unknown })?.id), (a as { at?: unknown })?.at),
    /** A file of a task, by the name its AI gave it. The task service decides which those are. */
    "host:output": (a) => {
      const { id, file } = (a ?? {}) as { id?: unknown; file?: unknown };
      const at = deps.core.service.client.file(String(id ?? ""), String(file ?? ""));
      if (!at) return { error: "not_found" };
      const r = transfers.offer(at);
      return "error" in r ? r : { ...r, name: path.basename(at) };
    },
    /** To choose a project that is here already. Names of folders only. */
    "host:folders": (a) => {
      const at = path.resolve(os.homedir(), String((a as { dir?: unknown })?.dir ?? "") || ".");
      try {
        const folders = readdirSync(at, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name).sort((x, y) => x.localeCompare(y)).slice(0, 500);
        return { dir: at, up: path.dirname(at) === at ? null : path.dirname(at), folders, git: existsSync(path.join(at, ".git")), on: foreignDisk(at) };
      } catch {
        return { error: "not_found" };
      }
    },
  };
  return { channels, transfers, dispose: transfers.dispose };
}
