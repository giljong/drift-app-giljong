import { expect, it } from "vitest";
import { createLeases, IDLE_MS, LOST_MS } from "../src/shared/terminal-lease";
import { fitOf, lineReader } from "../src/shared/host-protocol";

it("신호가 끊기거나 오래 치지 않으면 입력권이 풀리고, 번호는 얻을 때마다 커진다", () => {
  let at = 0;
  const l = createLeases(() => at);
  const [a, b] = [{ connection: "a", name: "노트북" }, { connection: "b", name: "데스크톱" }];
  const one = l.take("c", a);
  expect(one).toMatchObject({ ok: true, lease: { no: 1 } });
  at = LOST_MS;
  expect(l.take("c", b)).toMatchObject({ ok: false, by: { name: "노트북" } });
  at = LOST_MS + 1;
  expect(l.take("c", b)).toMatchObject({ ok: true, lease: { no: 2 } });
  expect(l.beat("c", 1)).toBe(false);
  // Signs of life alone do not keep it: nobody has typed for five minutes.
  const from = at;
  while (at - from < IDLE_MS) { at += 10_000; l.beat("c", 2); }
  expect(l.holder("c")).toMatchObject({ no: 2 });
  at += 1;
  expect(l.types("c", 2, "b")).toBe(false);
  expect(l.take("c", a)).toMatchObject({ lease: { no: 3 } });
  // The number alone does not let another connection type.
  expect(l.types("c", 3, "b")).toBe(false);
  expect(l.left("a")).toEqual(["c"]);
  expect(l.holder("c")).toBeNull();
});

it("프로토콜은 주 번호가 같으면 모두, 다르면 기본 명령만 쓰고 뒤처진 쪽을 알린다", () => {
  const mine = { major: 2, minor: 3 };
  expect(fitOf(mine, { major: 2, minor: 3 })).toEqual({ level: "all" });
  expect(fitOf(mine, { major: 2, minor: 1 })).toEqual({ level: "all", update: "host" });
  expect(fitOf(mine, { major: 2, minor: 9 })).toEqual({ level: "all" });
  expect(fitOf(mine, { major: 1, minor: 9 })).toEqual({ level: "basic", update: "host" });
  expect(fitOf(mine, { major: 3, minor: 0 })).toEqual({ level: "basic", update: "desktop" });
});

it("나뉘어 온 줄을 잇고, 너무 긴 줄과 JSON이 아닌 줄에서는 끝낸다", () => {
  const got: unknown[] = [], bad: string[] = [];
  const read = lineReader((o) => got.push(o), (e) => bad.push(e), 20);
  for (const p of ['{"a":', "1}\n{\"b\"", ':"가"}\n\n', "x".repeat(21), '{"c":1}\n']) read(p);
  expect(got).toEqual([{ a: 1 }, { b: "가" }]);
  expect(bad).toEqual(["line_too_long"]);
  lineReader((o) => got.push(o), (e) => bad.push(e))("[1]\n{}\n");
  expect(bad.at(-1)).toBe("not_json");
  expect(got).toHaveLength(2);
});
