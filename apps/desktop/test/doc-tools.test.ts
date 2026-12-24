import { describe, expect, it } from "vitest";
import { makeDocx, makePptx, makeXlsx, parseCsv, readDocx, readPptx, readXlsx, splitSlides, xlsxText } from "../electron/doc-tools";

describe("Word", () => {
  it("keeps headings, lists, tables and special characters", async () => {
    const text = readDocx(await makeDocx("# 제목 & <부제>\n\n본문 **굵게** 입니다.\n\n- 하나\n- 둘\n\n1. 첫째\n2. 둘째\n\n| 항목 | 값 |\n| --- | ---: |\n| 매출 | 1,200 |\n", "."));
    expect(text).toContain("# 제목 & <부제>");
    expect(text).toContain("본문 굵게 입니다.");
    expect(text).toContain("- 하나\n- 둘");
    expect(text).toContain("1. 첫째\n1. 둘째");
    expect(text).toContain("| 매출 | 1,200 |");
  });
});

describe("Excel", () => {
  const rows = parseCsv('이름,금액,비율,날짜,코드\n"김, ""A""","1,200",12.5%,2026-12-24,007\n합계,=SUM(B2:B2),,,\n');
  it("reads quoted CSV", () => {
    expect(rows[1]).toEqual(['김, "A"', "1,200", "12.5%", "2026-12-24", "007"]);
  });
  it("stores amounts as numbers, dates as dates, and identifiers as text", () => {
    const [s] = readXlsx(makeXlsx([{ name: "매출/요약", rows }]));
    expect(s!.name).toBe("매출 요약");
    expect(s!.rows[1]).toEqual(['김, "A"', "1200", "12.5%", "2026-12-24", "007"]);
    expect(s!.formulas).toEqual([{ cell: "B3", formula: "=SUM(B2:B2)", value: "1200" }]);
    const [odd] = readXlsx(makeXlsx([{ name: "a", rows: [["x"], ["=VLOOKUP(1,A1:A1,1)"]] }]));
    expect(xlsxText([odd!])).toContain("(not calculated yet)");
  });
  it("gives sheets different names", () => {
    const made = readXlsx(makeXlsx([{ name: "a", rows }, { name: "A", rows }]));
    expect(new Set(made.map((s) => s.name.toLowerCase())).size).toBe(2);
  });
});

describe("PowerPoint", () => {
  const md = "# 표지\n\n부제\n\n---\n\n## 현황\n\n- 첫째\n  - 세부\n\n```\n---\n```\n\n---\n\n## 표\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
  it("splits at rules, not inside code", () => expect(splitSlides(md)).toHaveLength(3));
  it("makes one slide per part with its text", async () => {
    const slides = readPptx(await makePptx(md, "."));
    expect(slides).toHaveLength(3);
    expect(slides[0]!.text).toContain("표지");
    expect(slides[1]!.text).toMatch(/현황[\s\S]*첫째[\s\S]*세부/);
    expect(slides[2]!.text).toMatch(/1[\s\S]*2/);
  });
});

it("refuses a file that is not what its name says", () => {
  expect(() => readDocx(new Uint8Array([1, 2, 3]))).toThrow();
});
