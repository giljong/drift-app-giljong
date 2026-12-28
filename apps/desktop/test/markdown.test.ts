import { beforeAll, describe, expect, it } from "vitest";

// markdown.ts registers a document-level click handler on import.
let renderMarkdown: (src: string) => string;
beforeAll(async () => {
  (globalThis as { document?: unknown }).document ??= { addEventListener() {} };
  ({ renderMarkdown } = await import("../src/renderer/markdown"));
});

describe("renderMarkdown", () => {
  it("shows raw HTML as text instead of rendering it", () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)">');
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("keeps only http(s)/mailto links", () => {
    expect(renderMarkdown("[a](https://x.y)")).toContain('href="https://x.y"');
    expect(renderMarkdown("[a](mailto:me@x.y)")).toContain('href="mailto:me@x.y"');
    const js = renderMarkdown("[a](javascript:alert(1))");
    expect(js).not.toContain("href");
    expect(js).toContain("a");
  });

  it("turns images into links instead of loading them", () => {
    const html = renderMarkdown("![logo](https://x.y/a.png)");
    expect(html).not.toContain("<img");
    expect(html).toContain('<a href="https://x.y/a.png"');
  });

  it("renders GFM strikethrough, rules and code blocks with escaping", () => {
    expect(renderMarkdown("~~old~~ new")).toContain("<del>old</del>");
    // A single tilde is a range.
    expect(renderMarkdown("6~7초에서 11~14초")).not.toContain("<del>");
    expect(renderMarkdown("a\n\n---\n\nb")).toContain("<hr");
    const code = renderMarkdown("```ts\nconst a = '<b>';\n```");
    expect(code).toContain('class="md-code-lang">ts<');
    expect(code).toContain("&lt;b&gt;");
  });
});
