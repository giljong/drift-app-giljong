import { describe, expect, it } from "vitest";
import { evaluator } from "../src/shared/formula";

const sales = { name: "매출", rows: [["월", "금액", "비율"], ["7월", "1,200", "10%"], ["8월", "800.5", ""], ["합계", "=SUM(B2:B3)", "=B2/B4"]] };
const calc = (formula: string): string | number | null => evaluator([sales, { name: "b c", rows: [[formula]] }])(1, 0, 0);

describe("spreadsheet formulas", () => {
  it("computes what AIs usually write", () => {
    expect(calc("=SUM(매출!B2:B3)")).toBe(2000.5);
    expect(calc("=매출!B4*2-1")).toBe(4000);
    expect(calc("=ROUND(AVERAGE('매출'!$B$2:$B$3),0)+MAX(1,2)*(3+1)")).toBe(1008);
    expect(calc("=-매출!C2+50%")).toBeCloseTo(0.4);
    expect(calc("=COUNT(매출!A1:C3)")).toBe(3);
    expect(calc('=COUNTIF(매출!A2:A3,"7월")')).toBe(1);
    expect(calc('=SUMIFS(매출!B2:B3,매출!A2:A3,"8월",매출!B2:B3,">=800")')).toBe(800.5);
    expect(calc('=SUMIF(매출!A2:A3,"7월",매출!B2:B3)')).toBe(1200);
    expect(calc('=IF(매출!B2=1200,"일치","불일치")')).toBe("일치");
    expect(calc('=COUNTIF(매출!A1:A4,"없음")&"건"')).toBe("0건");
    expect(evaluator([sales])(0, 3, 2)).toBeCloseTo(1200 / 2000.5);
  });

  it("leaves out what it cannot be sure of", () => {
    for (const f of ["=VLOOKUP(1,매출!A1:B2,2)", "=1/0", "=A1", "=2^3", "=없는시트!A1", "=SUM(A2:A3", "=매출!A2+1", '=COUNTIF(매출!A1:A4,"7*")']) expect(calc(f), f).toBeNull();
  });
});
