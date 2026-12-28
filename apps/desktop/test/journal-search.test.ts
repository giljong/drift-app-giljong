import { describe, expect, it } from "vitest";
import {
  buildSnippet,
  plainText,
  searchNotes,
  searchTerms,
} from "../electron/journal-search";

describe("plainText", () => {
  it("drops markdown syntax, images and html but keeps link text", () => {
    expect(
      plainText("# 제목\n- **굵게** [링크](https://x.y) ![img](media/a.png) <b>t</b>")
    ).toBe("제목 굵게 링크 t");
  });
});

describe("searchTerms", () => {
  it("lowercases and splits on whitespace", () => {
    expect(searchTerms("  Foo   bar ")).toEqual(["foo", "bar"]);
    expect(searchTerms("   ")).toEqual([]);
  });
});

describe("buildSnippet", () => {
  it("centers on the first hit with ellipses", () => {
    const text = `${"a".repeat(100)} target ${"b".repeat(100)}`;
    const s = buildSnippet(text, ["target"], 40);
    expect(s.startsWith("…")).toBe(true);
    expect(s.endsWith("…")).toBe(true);
    expect(s).toContain("target");
  });
});

describe("searchNotes", () => {
  const notes = [
    { id: "1", title: "일일보고 12/01", body: "배포 준비, 인박스 수정" },
    { id: "2", title: "회의", body: "Drift 메모 검색 기능 논의" },
    { id: "3", title: "Weekly", body: "nothing here" },
  ];

  it("requires every term across title and body", () => {
    expect(searchNotes(notes, "일일보고 인박스").map((h) => h.id)).toEqual(["1"]);
    expect(searchNotes(notes, "drift 검색").map((h) => h.id)).toEqual(["2"]);
    expect(searchNotes(notes, "weekly").map((h) => h.id)).toEqual(["3"]);
  });

  it("gives a body snippet, empty when only the title matched", () => {
    expect(searchNotes(notes, "인박스")[0]?.snippet).toContain("인박스");
    expect(searchNotes(notes, "weekly")[0]?.snippet).toBe("");
  });

  it("returns nothing for an empty query", () => {
    expect(searchNotes(notes, "  ")).toEqual([]);
  });
});
