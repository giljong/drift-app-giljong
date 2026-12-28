import { describe, expect, it } from "vitest";
import {
  buildErrorFixPrompt,
  buildVerifySummary,
  detectVerifyCommands,
  extractErrorSummary,
  filterCodeFiles,
  hasCodeChanges,
  isCodeFile,
  normalizeVerifyCommands,
  resolveVerifyCommands,
  verifyFailure,
  cleanVerifyText,
} from "../src/shared/verify-core";

it("실패 근거를 남기고 파일 위치만으로 이번 변경을 원인으로 단정하지 않는다", () => {
  for (const [output, cause] of [["EACCES", "permission"], ["EAI_AGAIN", "transient"],
    ["command not found", "environment"], ["src/a.ts(1,2): error TS2322", "unknown"], ["시간", "timeout"]]) {
    const failure = verifyFailure({ output, timedOut: cause === "timeout", command: "test", exitCode: 1, durationMs: 1 });
    expect(failure.cause).toBe(cause);
    expect(failure.reason).toBeTruthy();
  }
  expect(cleanVerifyText("API_TOKEN=abcdef1234567890")).not.toContain("abcdef1234567890");
});

describe("detectVerifyCommands", () => {
  it("picks typecheck, test and lint when present", () => {
    expect(
      detectVerifyCommands({
        scripts: {
          typecheck: "tsc --noEmit",
          test: "vitest run",
          lint: "eslint .",
          build: "vite build",
        },
      })
    ).toEqual(["npm run typecheck", "npm test", "npm run lint"]);
  });

  it("supports type-check / tsc aliases and ignores placeholder tests", () => {
    expect(detectVerifyCommands({ scripts: { "type-check": "tsc" } })).toEqual([
      "npm run type-check",
    ]);
    expect(
      detectVerifyCommands({
        scripts: {
          test: 'echo "Error: no test specified" && exit 1',
        },
      })
    ).toEqual([]);
    expect(detectVerifyCommands(null)).toEqual([]);
    expect(detectVerifyCommands({})).toEqual([]);
  });
});

describe("normalizeVerifyCommands / resolveVerifyCommands", () => {
  it("normalizes arrays and treats non-arrays as auto (null)", () => {
    expect(normalizeVerifyCommands(undefined)).toBeNull();
    expect(normalizeVerifyCommands("npm test")).toBeNull();
    expect(normalizeVerifyCommands(["  npm test \n ", "npm test", "", "npm run lint"])).toEqual([
      "npm test",
      "npm run lint",
    ]);
    expect(normalizeVerifyCommands([])).toEqual([]);
    expect(normalizeVerifyCommands(Array.from({ length: 12 }, (_, i) => `echo ${i}`))).toHaveLength(8);
  });

  it("prefers configured commands and reports the source", () => {
    const pkg = { scripts: { typecheck: "tsc", test: "vitest" } };
    expect(resolveVerifyCommands(["pnpm verify"], pkg)).toEqual({
      commands: ["pnpm verify"],
      source: "config",
    });
    expect(resolveVerifyCommands(null, pkg)).toEqual({
      commands: ["npm run typecheck", "npm test"],
      source: "auto",
    });
    expect(resolveVerifyCommands([], pkg)).toEqual({ commands: [], source: "none" });
    expect(resolveVerifyCommands(null, {})).toEqual({ commands: [], source: "none" });
  });
});

describe("code change detection", () => {
  it("treats code files as code and docs/lockfiles/generated output as not", () => {
    expect(isCodeFile("src/app.ts")).toBe(true);
    expect(isCodeFile("apps/desktop/src/renderer/board-pane.tsx")).toBe(true);
    expect(isCodeFile("styles.css")).toBe(true);
    expect(isCodeFile("package.json")).toBe(true);
    expect(isCodeFile("README.md")).toBe(false);
    expect(isCodeFile("docs/guide/intro.mdx")).toBe(false);
    expect(isCodeFile("image.png")).toBe(false);
    expect(isCodeFile("notes.txt")).toBe(false);
    expect(isCodeFile("package-lock.json")).toBe(false);
    expect(isCodeFile("node_modules/pkg/index.js")).toBe(false);
    expect(isCodeFile("dist/app.js")).toBe(false);
    expect(isCodeFile("bundle.min.js")).toBe(false);
  });

  it("filters and checks lists", () => {
    expect(filterCodeFiles(["README.md", "src/a.ts", "a.png"])).toEqual(["src/a.ts"]);
    expect(hasCodeChanges(["README.md", "a.png"])).toBe(false);
    expect(hasCodeChanges(["README.md", "src/a.ts"])).toBe(true);
  });
});

describe("extractErrorSummary", () => {
  it("keeps file paths and error lines while trimming noise", () => {
    const noise = Array.from({ length: 80 }, (_, i) => `progress ${i}/80 downloading...`).join("\n");
    const log = [
      "> my-app@1.0.0 typecheck",
      "> tsc --noEmit",
      noise,
      "\x1b[31msrc/auth.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.\x1b[0m",
      "  const x: number = \"a\";",
      "         ~",
      "src/user.ts(40,7): error TS2339: Property 'id' does not exist on type 'User'.",
      noise,
      "3 errors",
    ].join("\n");
    const out = extractErrorSummary(log, { maxLines: 30 });
    expect(out).toContain("src/auth.ts(12,5): error TS2322");
    expect(out).toContain("src/user.ts(40,7): error TS2339");
    expect(out).not.toContain("progress 0/80");
    expect(out).not.toContain("\x1b[");
    expect(out.split("\n").length).toBeLessThanOrEqual(31);
  });

  it("extracts test failure blocks with context lines", () => {
    const log = [
      " RUN  v3.2.7",
      " ✓ test/ok.test.ts (3 tests)",
      " FAIL  test/app.test.ts > renders board",
      "AssertionError: expected 1 to be 2",
      "  Expected: 2",
      "  Received: 1",
      " ❯ test/app.test.ts:12:5",
      " Test Files  1 failed | 1 passed",
    ].join("\n");
    const out = extractErrorSummary(log);
    expect(out).toContain("FAIL  test/app.test.ts");
    expect(out).toContain("AssertionError: expected 1 to be 2");
    expect(out).toContain("test/app.test.ts:12:5");
  });

  it("falls back to the tail and caps length", () => {
    const tail = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n");
    const out = extractErrorSummary(tail, { maxLines: 20 });
    expect(out.split("\n")).toHaveLength(21); // 20 lines + "… (일부 생략)"
    expect(out).toContain("line 59");
    expect(out).not.toContain("line 0\n");
    const long = "x".repeat(500) + " error TS1";
    expect(extractErrorSummary(long, { maxLineLength: 100 }).split("\n")[0]!.length).toBeLessThanOrEqual(100);
    expect(extractErrorSummary("")).toBe("");
  });
});

describe("verify summaries and fix prompt", () => {
  it("summarizes command results compactly", () => {
    expect(
      buildVerifySummary([
        { command: "npm run typecheck", exitCode: 0, durationMs: 10, output: "" },
        { command: "npm test", exitCode: 1, durationMs: 20, output: "" },
      ])
    ).toBe("typecheck ✓ · test ✗");
    expect(
      buildVerifySummary([
        { command: "npm test", exitCode: null, durationMs: 20, output: "", timedOut: true },
      ])
    ).toBe("test ⏱");
  });

  it("builds the error-only follow-up prompt", () => {
    const prompt = buildErrorFixPrompt({
      title: "결제",
      commands: ["npm run typecheck", "npm test"],
      summary: "typecheck ✓ · test ✗",
      errorSummary: "src/a.ts(1,1): error TS2322: boom",
      logTail: "huge log",
    });
    expect(prompt).toContain("로컬 검증에서 오류가 났어");
    expect(prompt).toContain("npm run typecheck → npm test");
    expect(prompt).toContain("typecheck ✓ · test ✗");
    expect(prompt).toContain("src/a.ts(1,1): error TS2322: boom");
    expect(prompt).not.toContain("huge log");
    const fallback = buildErrorFixPrompt({ logTail: "a\nb\nc" });
    expect(fallback).toContain("a\nb\nc");
    expect(buildErrorFixPrompt({})).toContain("오류 요약을 추출하지 못했습니다");
  });
});

it("a summary keeps no secret of a command that is cut", () => {
  expect(buildVerifySummary([{ command: "check --token SAMPLE_DEMO_1234567", exitCode: 0 } as never])).not.toContain("SAMPLE");
});
