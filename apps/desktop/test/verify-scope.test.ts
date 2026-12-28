import { describe, expect, it, vi } from "vitest";
import { requiresFullCheck, selectVerifyCommands } from "../electron/verify-scope";

vi.mock("node:fs/promises", () => ({
  readFile: async () => JSON.stringify({ name: "@drift/desktop", scripts: { test: "vitest run", "test:related": "vitest related --run" } }),
  lstat: async (file: string) => {
    if (file.endsWith("gone.ts")) throw new Error("파일 없음");
    return { isFile: () => true };
  },
}));

const commands = ["npm run typecheck", "npm test", "npm run lint"];
const plan = (test: string, files: string[], options = {}, scripts = {}) =>
  selectVerifyCommands(commands, { scripts: { test, ...scripts } }, process.cwd(), process.cwd(), { files, ...options });

describe("자동 검사 범위", () => {
  it("필수 명령과 순서를 보존하고 중복 경로를 제거한다", async () => {
    expect(await plan("jest", ["src/b.ts", "src/a.ts", "src/b.ts"])).toEqual([
      commands[0], "npm test -- --findRelatedTests src/a.ts src/b.ts", commands[2],
    ]);
    expect((await plan("vitest run", ["test/a.test.ts"]))[1]).toBe("npm test -- test/a.test.ts");
    expect((await plan("vitest", ["src/a.ts"]))[1]).toBe("npm test -- related --run src/a.ts");
  });
  it("불확실한 경로, 설정, 삭제, 훅, 수동 요청은 전체 실행한다", async () => {
    for (const files of [[], ["src/gone.ts"], ["src/setup.ts"], ["src/a.ts", "package.json"],
      ["../src/a.ts"], ["src/a&b.ts"], ["src/a.ts", "src/a.test.ts"], ["src/.hidden.ts"]]) {
      expect(await plan("jest", files)).toEqual(commands);
    }
    for (const test of ["vitest run", "npm run ci", "jest && build"]) expect(await plan(test, ["src/a.ts"])).toEqual(commands);
    for (const option of [{ full: true }, { fresh: true }]) expect(await plan("jest", ["src/a.ts"], option)).toEqual(commands);
    expect(await plan("jest", ["src/a.ts"], {}, { pretest: "build" })).toEqual(commands);
  });
});

it("일반 데스크톱 변경은 의존 테스트를 선택하고 공통 코드·정책·삭제는 전체 범위를 유지한다", async () => {
  const test = "npm run test -w @drift/desktop && npm run test -w @drift/server";
  const files = ["apps/desktop/electron/accounts.ts", "apps/desktop/test/accounts.test.ts"];
  expect(await plan(test, files)).toEqual([commands[0],
    "npm run test:related -w @drift/desktop -- electron/accounts.ts test/accounts.test.ts", commands[2]]);
  for (const f of ["src/shared/task.ts", "electron/tasks/engine.ts", "electron/team/service.ts", "electron/gone.ts", "electron/main.ts", "src/renderer/style.css", "electron/a&b.ts"])
    expect(await plan(test, [...files, "apps/desktop/" + f])).toEqual(commands);
  // Notes about the work go along with nearly every change of this repository; nothing reads them.
  expect(await plan(test, [...files, "docs/workspace/HANDOVER.md", "CLAUDE.md"])).toEqual(await plan(test, files));
  for (const only of [["CLAUDE.md"], [...files, "docs/guide/index.html"], [...files, "apps/desktop/notes.md"]]) expect(await plan(test, only)).toEqual(commands);
  expect(await plan("jest", ["src/a.ts", "README.md"])).toEqual(commands);
  expect(await plan(test, files, { full: true })).toEqual(commands);
  expect(await plan(test, files, {}, { posttest: "check" })).toEqual(commands);
});

it("릴리스 금지와 실제 전체 회귀 요청을 구분한다", () => {
  expect(requiresFullCheck("공개 릴리스 및 배포는 진행하지 않는다.")).toBe(false);
  for (const text of ["main 병합 전", "main에 병합", "배포 준비", "전체 회귀 검사", "릴리스 금지. 전체 테스트 실행", "merge into main"])
    expect(requiresFullCheck(text)).toBe(true);
});
