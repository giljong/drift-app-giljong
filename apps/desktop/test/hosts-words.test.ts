import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { hostsEn, hostsKo } from "../src/renderer/hosts-i18n";

/** Answers to a program that asks wrongly, never to what a user does. */
const INTERNAL = new Set(["bad_input", "no_transfer"]);

it("실행 환경이 답하는 오류마다 두 언어의 안내가 있다", () => {
  const codes = new Set(["hosts", "host"].flatMap((d) => {
    const dir = path.resolve(__dirname, "../electron", d);
    return readdirSync(dir).flatMap((f) => [...readFileSync(path.join(dir, f), "utf8").matchAll(/\berror: "([a-z_]+)"/g)].map((m) => m[1]!));
  }));
  expect(codes.size).toBeGreaterThan(20);
  for (const words of [hostsEn, hostsKo] as Array<Record<string, string>>)
    expect([...codes].filter((c) => !INTERNAL.has(c) && !words[`hosts.err.${c}`])).toEqual([]);
});
