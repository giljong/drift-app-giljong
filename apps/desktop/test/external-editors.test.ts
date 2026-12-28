import { describe, expect, it } from "vitest";
import { detectExternalEditors, type DetectEnv } from "../electron/external-editors";

function env(
  platform: NodeJS.Platform,
  files: string[],
  extra: NodeJS.ProcessEnv = {}
): DetectEnv {
  const set = new Set(files);
  return { platform, home: "/Users/me", env: extra, exists: (p) => set.has(p) };
}

describe("detectExternalEditors", () => {
  it("finds macOS apps in /Applications and ~/Applications, in menu order", () => {
    const eds = detectExternalEditors(
      env("darwin", [
        "/Applications/Zed.app",
        "/Users/me/Applications/Visual Studio Code.app",
        "/Users/me/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
      ])
    );
    expect(eds.map((e) => e.id)).toEqual(["vscode", "zed"]);
    expect(eds[0].launch).toEqual({
      cmd: "/Users/me/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
      args: ["-n"],
    });
    expect(eds[1].launch).toEqual({ cmd: "open", args: ["-a", "/Applications/Zed.app"] });
  });

  it("falls back to `open -a` when the bundled CLI is missing", () => {
    const [cursor] = detectExternalEditors(env("darwin", ["/Applications/Cursor.app"]));
    expect(cursor.launch).toEqual({ cmd: "open", args: ["-a", "/Applications/Cursor.app"] });
  });

  it("uses Windows install dirs, then CLI shims on PATH", () => {
    const eds = detectExternalEditors(
      env(
        "win32",
        [
          "C:\\Users\\me\\AppData\\Local\\Programs\\cursor\\Cursor.exe",
          "C:\\tools\\code.cmd",
        ],
        {
          LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
          ProgramFiles: "C:\\Program Files",
          PATH: "C:\\tools;C:\\Windows",
        }
      )
    );
    expect(eds.map((e) => e.id)).toEqual(["cursor", "vscode"]);
    expect(eds[0].launch.shell).toBeUndefined();
    expect(eds[1].launch).toEqual({ cmd: "C:\\tools\\code.cmd", args: ["-n"], shell: true });
  });

  it("finds Linux editors on PATH", () => {
    const eds = detectExternalEditors(
      env("linux", ["/usr/bin/subl", "/usr/local/bin/code"], { PATH: "/usr/local/bin:/usr/bin" })
    );
    expect(eds.map((e) => e.id)).toEqual(["vscode", "sublime"]);
  });
});
