import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { gitBin } from "../electron/git-bin";

describe.runIf(process.platform === "darwin")("the git behind the stand-in", () => {
  let dir: string, tools: string, link: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "drift-git-"));
    tools = path.join(dir, "tools");
    mkdirSync(path.join(tools, "usr/bin"), { recursive: true });
    writeFileSync(path.join(tools, "usr/bin/git"), "");
    link = path.join(dir, "link");
    symlinkSync(tools, link);
  });
  it("is called directly, but not in the place of the user's own", () => {
    expect(gitBin({ PATH: "/usr/bin" }, link)).toBe(path.join(tools, "usr/bin/git"));
    mkdirSync(path.join(dir, "mine"));
    writeFileSync(path.join(dir, "mine/git"), "");
    expect(gitBin({ PATH: `${dir}/mine:/usr/bin` }, link)).toBe("git");
  });
  it("falls back when there are no tools, or others are named", () => {
    expect(gitBin({ PATH: "/usr/bin" }, path.join(dir, "none"))).toBe("git");
    expect(gitBin({ PATH: "/usr/bin", DEVELOPER_DIR: "/x" }, link)).toBe("git");
  });
});
