import { expect, it } from "vitest";
import { terminalCwd } from "../electron/terminal-cwd";

it("Windows 로컬 터미널의 기존 보드 및 OSC 7 드라이브 경로를 복원한다", () => {
  expect(terminalCwd("/C:/사용자/작업 폴더", true, "win32")).toBe("C:/사용자/작업 폴더");
  expect(terminalCwd("/d:/", true, "win32")).toBe("d:/");
});

it("원격 경로와 다른 운영체제, 기본 경로 형식을 유지한다", () => {
  expect(terminalCwd("/C:/work", false, "win32")).toBe("/C:/work");
  expect(terminalCwd("/C:/work", true, "linux")).toBe("/C:/work");
  for (const cwd of ["C:/work", "C:\\work", "//server/share", "/tmp/a", "/C:relative"]) {
    expect(terminalCwd(cwd, true, "win32")).toBe(cwd);
  }
});
