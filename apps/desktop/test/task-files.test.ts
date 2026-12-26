import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createTaskFiles } from "../electron/tasks/files";

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("keeps none of the files when one of them cannot be copied", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "drift-files-"));
  try {
    const files = createTaskFiles({ filesDir: () => path.join(dir, "tasks"), docs: {} as never });
    const [mine, open, shut] = ["a.txt", "private.txt", "locked.txt"].map((n) => { const f = path.join(dir, n); writeFileSync(f, n); return f; });
    const first = files.attach([{ path: mine! }]);
    if ("error" in first) throw new Error(first.error);
    const into = path.dirname(first[0]!.path);
    chmodSync(shut!, 0);
    expect(files.attach([{ path: open! }, { path: shut! }], into)).toEqual({ error: "attachment_unreadable" });
    expect(readdirSync(into)).toEqual(["a.txt"]);
    // One that is refused at once leaves no empty folder behind.
    expect(files.attach([{ path: path.join(dir, "none") }])).toEqual({ error: "attachment_missing" });
    expect(readdirSync(path.join(dir, "tasks", "input"))).toHaveLength(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
