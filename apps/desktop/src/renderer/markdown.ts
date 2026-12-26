import { Marked, type Tokens } from "marked";
import { icons } from "./icons.js";
import { t } from "./i18n.js";
import { showToast } from "./toast.js";
import { copyText } from "./clipboard.js";

// 코드 블록 복사 버튼: renderMarkdown 결과가 어디에 그려지든(채팅·수신함 등) 한 곳에서 처리한다
document.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement | null)?.closest?.("[data-copy-code]");
  if (!btn) return;
  e.preventDefault();
  const text = btn.closest("pre.md-code")?.querySelector("code")?.textContent ?? "";
  if (!text) return;
  void copyText(text).then((ok) => {
    showToast(ok ? t("chat.copied") : t("chat.copyFail"), ok ? "ok" : "error");
  });
});

// 코드 블록 문법 색: 어디에 그려지든 한 곳에서 비동기로 입힌다 (에디터와 같은 One Dark 색)
const HL_MAX_CHARS = 20_000;
let hlQueued = false;
function highlightPending(): void {
  hlQueued = false;
  for (const code of document.querySelectorAll<HTMLElement>("pre.md-code code[data-lang]:not([data-hl])")) {
    code.dataset.hl = "1";
    const text = code.textContent ?? "";
    if (!text || text.length > HL_MAX_CHARS) continue;
    const lang = code.dataset.lang ?? "";
    void import("./artifact-preview.js")
      .then((m) => m.highlightLinesByLang(lang, text.split("\n")))
      .then((lines) => {
      if (lines && code.isConnected && code.textContent === text) code.innerHTML = lines.join("\n");
    });
  }
}
if (typeof MutationObserver !== "undefined" && typeof document !== "undefined" && document.documentElement) {
  new MutationObserver(() => {
    if (hlQueued) return;
    hlQueued = true;
    requestAnimationFrame(highlightPending);
  }).observe(document.documentElement, { childList: true, subtree: true });
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** http(s)·mailto 만 링크로 살린다 — javascript:, data:, file: 등은 버린다. */
function safeHref(href: string): string | null {
  const h = href.trim();
  return /^(https?:|mailto:)/i.test(h) ? h : null;
}

// 수신함·채팅은 외부(다른 세션·채널)에서 온 글을 그대로 그리므로,
// 원문 HTML 은 실행하지 않고 글자로 보여준다. 나머지는 GFM 그대로.
const md = new Marked({
  gfm: true,
  breaks: true,
  tokenizer: {
    // "6~7초, 11~14초": one tilde is a range in Korean, only two strike something out.
    del(src: string): Tokens.Del | undefined {
      const m = /^~~(?=[^\s~])([\s\S]*?[^\s~])~~(?=[^~]|$)/.exec(src);
      return m ? { type: "del", raw: m[0], text: m[1]!, tokens: this.lexer.inlineTokens(m[1]!) } : undefined;
    },
  },
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag) {
      return escapeHtml(text);
    },
    heading({ tokens, depth }: Tokens.Heading) {
      return `<h${depth} class="md-h">${this.parser.parseInline(tokens)}</h${depth}>`;
    },
    code({ text, lang }: Tokens.Code) {
      const label = (lang || "").trim().split(/\s+/)[0] || "code";
      const copy = escapeHtml(t("chat.copyCode"));
      return `<pre class="md-code"><div class="md-code-bar"><span class="md-code-lang">${escapeHtml(label)}</span><button type="button" class="md-copy" data-copy-code data-i18n-title="chat.copyCode" title="${copy}" aria-label="${copy}">${icons.copy(12)}</button></div><code${lang ? ` data-lang="${escapeHtml(label)}"` : ""}>${escapeHtml(text.replace(/\n$/, ""))}</code></pre>`;
    },
    codespan({ text }: Tokens.Codespan) {
      return `<code class="md-inline">${escapeHtml(text)}</code>`;
    },
    list(token: Tokens.List) {
      const tag = token.ordered ? "ol" : "ul";
      const start = token.ordered && token.start !== 1 && token.start !== "" ? ` start="${Number(token.start)}"` : "";
      const items = token.items.map((it) => this.listitem(it)).join("");
      return `<${tag} class="md-list"${start}>${items}</${tag}>`;
    },
    table(token: Tokens.Table) {
      const cell = (c: Tokens.TableCell, tag: "th" | "td") =>
        `<${tag}${c.align ? ` style="text-align:${c.align}"` : ""}>${this.parser.parseInline(c.tokens)}</${tag}>`;
      const head = token.header.map((c) => cell(c, "th")).join("");
      const body = token.rows
        .map((r) => `<tr>${r.map((c) => cell(c, "td")).join("")}</tr>`)
        .join("");
      return `<div class="md-table-wrap"><table class="md-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
    },
    link({ href, title, tokens }: Tokens.Link) {
      const inner = this.parser.parseInline(tokens);
      const safe = safeHref(href);
      if (!safe) return inner;
      const ttl = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${escapeHtml(safe)}"${ttl} rel="noreferrer">${inner}</a>`;
    },
    image({ href, text }: Tokens.Image) {
      // 원격 이미지를 자동으로 불러오지 않는다 — 대체 텍스트를 링크로만 보여준다
      const alt = escapeHtml(text || href);
      const safe = safeHref(href);
      return safe ? `<a href="${escapeHtml(safe)}" rel="noreferrer">${alt}</a>` : alt;
    },
  },
});

/** Markdown for chat bubbles, inbox directives and meeting summaries (GFM via marked). */
export function renderMarkdown(src: string): string {
  return md.parse(src, { async: false }) as string;
}
