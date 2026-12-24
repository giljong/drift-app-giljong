import { mkdtempSync, realpathSync } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseLsofCwds, readProcessCwds } from "@drift/host-local";

describe("folders of running shells", () => {
  it("reads one lsof answer for several processes", () => {
    expect(parseLsofCwds("p10\nfcwd\nn/Users/a/b c\np12\nfcwd\nn/tmp\n")).toEqual(new Map([[10, "/Users/a/b c"], [12, "/tmp"]]));
    expect(parseLsofCwds("")).toEqual(new Map());
  });

  it.skipIf(process.platform === "win32")("asks the system once, and a process that is gone does not spoil the others", async () => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "drift-폴더-")));
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { cwd: dir, stdio: "ignore" });
    try {
      const found = await readProcessCwds([process.pid, child.pid!, 2 ** 22 + 12345]);
      expect(found.get(child.pid!)?.normalize("NFC")).toBe(dir.normalize("NFC"));
      expect(found.has(process.pid)).toBe(true);
      expect(found.size).toBe(2);
    } finally {
      child.kill();
    }
  });
});
