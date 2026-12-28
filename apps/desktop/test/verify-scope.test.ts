import { describe, expect, it, vi } from "vitest";
import { selectVerifyCommands } from "../electron/verify-scope";

vi.mock("node:fs/promises", () => ({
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
