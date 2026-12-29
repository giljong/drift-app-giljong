// 수신함 화면: 왼쪽 목록(nav-view) + 가운데 미리보기(inbox-stage) + 보내기 창 + 설정 › 수신함.
// 데이터·서버는 electron/inbox/service.ts 가 맡고, 여기서는 그리기와 사용자 동작만 한다.
import { attachDrawerResize } from "./drawer-resize.js";
import "./inbox.css";
import { icons } from "./icons.js";
import { renderMarkdown } from "./markdown.js";
import { growField, sends } from "./send-request.js";
import { showToast } from "./toast.js";
import { copyText } from "./clipboard.js";
import { INBOX_DND_TYPE } from "./board-pane.js";
import { t } from "./i18n.js";
import type { TaskOrigin } from "../shared/task-core.js";
import { isTaskResult, requestText } from "../shared/task-origin.js";
import { askFsConfirm } from "./files-tree.js";

const CHANNELS = ["aos", "ios", "web", "back"] as const;
type Channel = (typeof CHANNELS)[number];
type Part = { ch: Channel; name: string; mtime: string; title: string; text: string };
type Handled = { by: string; how: string; at: number };
type Entry = {
  id: string; title: string; from: string; bundle: string | null; direct: boolean; at: number;
  chs: Channel[]; parts: Part[]; unread: boolean; handled: Handled | null; to?: string[];
};
type Person = { id: string; name: string; mine: boolean; version: string; channels: Channel[]; answers: Channel[]; state: "idle" | "working" | "away" };
type QaItem = {
  id: string; to: Channel; question: string; from: string; at: number;
  answer: string | null; by: string | null; answeredAt: number | null; mine: boolean; answering: boolean;
};
type State = {
  conn: "unconfigured" | "connecting" | "online" | "offline" | "error" | "hidden";
  connError: string | null;
  server: { source: "env" | "saved" | "none"; url: string | null; tokenSaved: boolean; version: string | null };
  prefs: { name: string; channels: Channel[]; prefix: string; notify: boolean; badge: boolean; hidden: boolean; answerFolders: Array<{ cwd: string; channel: Channel }>; lastCwdByChannel: Partial<Record<Channel, string>> };
  me: string;
  entries: Entry[];
  presence: Person[];
  loading: boolean;
  listError: string | null;
  checkedAt: number;
  qa: QaItem[];
  qaError: string | null;
  sent: Entry[];
};
type Session = { cardId: string; title: string; cwd: string; status: string };
type Filter = "all" | "unread" | "direct" | "handled" | "sent";

const esc = (s: string) =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

function ago(ms: number): string {
  const d = Date.now() - ms;
  if (d < 60_000) return "방금";
  if (d < 3600_000) return `${Math.floor(d / 60_000)}분 전`;
  if (d < 24 * 3600_000) return `${Math.floor(d / 3600_000)}시간 전`;
  if (d < 48 * 3600_000) return "어제";
  return `${Math.floor(d / (24 * 3600_000))}일 전`;
}
const clock = (ms: number) =>
  new Date(ms).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
const chip = (c: string) => `<span class="ib-ch ib-ch-${esc(c)}">${esc(c)}</span>`;
const howText = (h: Handled) => `${h.by} · ${ago(h.at)} ${h.how === "run" ? "실행" : "넣기만"}`;
const sessionState = (s: string) => (s === "running" ? "일하는 중" : s === "waiting" ? "확인 대기" : "쉬는 중");

export type InboxPane = {
  /** 레일에서 수신함을 열었을 때·닫았을 때 */
  setActive: (on: boolean) => void;
  /** 파일 트리·에디터에서 .md 를 보내기 */
  openSend: (filePath: string) => Promise<void>;
  /** 설정 › 수신함 칸을 그린다 */
  mountSettings: (host: HTMLElement) => void;
  /** 보드의 Claude 카드에 지시서를 끌어 놓았을 때 */
  dropOnCard: (entryId: string, cardId: string, run: boolean) => Promise<void>;
  /** ⌘F: 미리보기 창이 열려 있으면 본문 찾기를 열고 true */
  find: () => boolean;
  /** 수신함 서버가 설정돼 있는지 */
  configured: () => boolean;
  /** 개인 업무 상태가 바뀜 */
  refreshLinked: () => void;
};

export function mountInboxPane(opts: {
  listHost: HTMLElement;
  stageHost: HTMLElement;
  onBadge: (unread: number) => void;
  openSettings: () => void;
  /** 수신함 화면으로 바꾸기 */
  show: () => void;
  openExternal: (url: string) => void;
  /** 보드에서 그 카드로 옮겨 포커스 */
  focusCard: (cardId: string) => void;
  readFile: (p: string) => Promise<{ kind: string; content?: string } | { error: string }>;
  /** 개인 AI 팀에 맡기기 (tasks-ui.ts 의 새 업무 칸을 채운다) */
  delegate: (seed: { goal: string; cwd?: string; origin: TaskOrigin }) => void;
  /** 이 지시서로 만든 개인 업무 */
  linkedTask: (entryId: string) => { id: string; status: string } | null;
  openTask: (taskId: string) => void;
}): InboxPane {
  const api = window.cursorTerm.inbox;
  let st: State | null = null;
  let active = false;
  /** 보드 위에 뜨는 미리보기 창이 열려 있는지 */
  let open = false;
  let filter: Filter = "all";
  let query = "";
  const chOff = new Set<Channel>();
  let selId: string | null = null;
  let sessions: Session[] = [];
  let pickedCard: string | null = null;
  let presOpen = false;
  // 질문·답 탭
  let tab: "mail" | "qa" = "mail";
  // 지시서 › 보냄 필터에서 고른 것
  let sentSel: string | null = null;
  let qaSel: string | null = null;
  let qaCh: Channel = "back";
  let qaDraft = "";
  let qaSending = false;
  const settingsRenderers: Array<() => void> = [];

  // ── 목록(왼쪽) 뼈대 ──
  opts.listHost.innerHTML = `
    <div class="ib-head">
      <div class="ib-tabs" role="tablist" aria-label="수신함 보기" data-ib-tabs></div>
      <button type="button" class="icon ghost" data-ib-markall title="모두 읽음으로" aria-label="모두 읽음으로">${icons.check(14)}</button>
      <button type="button" class="icon ghost" data-ib-refresh title="새 지시서 확인" aria-label="새 지시서 확인">${icons.refresh(14)}</button>
    </div>
    <div class="ib-tools">
      <label class="ib-search">${icons.search(12)}<span class="ib-sr">지시서 검색</span><input type="search" data-ib-q placeholder="제목·보낸 사람 검색" /></label>
      <div class="ib-seg" role="radiogroup" aria-label="상태 필터" data-ib-filters></div>
      <div class="ib-chfilter" data-ib-chs></div>
    </div>
    <div class="ib-setup hidden" data-ib-setup></div>
    <ul class="ib-list" role="listbox" aria-label="지시서 목록" data-ib-list></ul>
    <div class="ib-pres hidden" data-ib-pres role="region" aria-label="접속자"></div>
    <div class="ib-foot" data-ib-foot></div>`;
  const $l = <T extends HTMLElement>(sel: string) => opts.listHost.querySelector(sel) as T;
  $l<HTMLInputElement>("[data-ib-q]").addEventListener("input", (e) => { query = (e.target as HTMLInputElement).value.trim().toLowerCase(); renderList(); });
  $l("[data-ib-refresh]").addEventListener("click", async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.classList.add("is-spinning");
    try { await (tab === "qa" ? api.qaRefresh() : api.refresh()); } finally { b.classList.remove("is-spinning"); }
  });
  $l("[data-ib-markall]").addEventListener("click", () => void api.markAllRead());
  // 필터 줄: 세로 휠도 좌우로 민다(트랙패드는 그대로 좌우)
  $l("[data-ib-filters]").addEventListener("wheel", (e) => {
    const el = e.currentTarget as HTMLElement;
    if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    e.preventDefault();
    el.scrollLeft += e.deltaY;
  }, { passive: false });

  // ── 미리보기(가운데) 뼈대 ──
  opts.stageHost.innerHTML = `<div class="ib-drawer-grip" data-ib-grip role="separator" aria-orientation="vertical" aria-label="창 너비 조절"></div><div class="ib-stage" data-ib-stage></div>`;
  const stageEl = opts.stageHost.querySelector("[data-ib-stage]") as HTMLElement;
  opts.stageHost.setAttribute("role", "dialog");
  opts.stageHost.setAttribute("aria-label", "수신함 미리보기");

  // ── 보드 위 창: 열기·닫기, 너비 조절, 넣을 카드 강조 ──
  attachDrawerResize(
    opts.stageHost,
    opts.stageHost.querySelector("[data-ib-grip]") as HTMLElement,
    "drift.inbox.drawerWidth"
  );
  function markTarget(cardId: string | null) {
    document.querySelectorAll(".board-card.is-ib-target").forEach((el) => el.classList.remove("is-ib-target"));
    if (cardId && active && open) document.querySelector(`.board-card[data-card-id="${CSS.escape(cardId)}"]`)?.classList.add("is-ib-target");
  }
  function setOpen(v: boolean) {
    open = v;
    opts.stageHost.classList.toggle("open", active && open);
    if (!(active && open)) { markTarget(null); closeFind(); }
  }
  // ── 본문 찾기 (⌘F) ──
  const findBar = document.createElement("div");
  findBar.className = "ib-find cm-simple-find hidden";
  findBar.innerHTML = `
    <span class="cm-simple-find-ico" aria-hidden="true">${icons.search(14)}</span>
    <input class="cm-simple-find-input" type="text" placeholder="찾기" autocomplete="off" spellcheck="false" />
    <span class="ib-find-n" data-find-n></span>
    <div class="cm-simple-find-actions">
      <button type="button" class="cm-simple-find-btn" data-find="prev" title="이전 (⇧Enter)" aria-label="이전">${icons.chevronUp(14)}</button>
      <button type="button" class="cm-simple-find-btn" data-find="next" title="다음 (Enter)" aria-label="다음">${icons.chevronDown(14)}</button>
      <button type="button" class="cm-simple-find-btn" data-find="close" title="닫기 (Esc)" aria-label="닫기">${icons.close(14)}</button>
    </div>`;
  opts.stageHost.append(findBar);
  const findInput = findBar.querySelector("input") as HTMLInputElement;
  const findN = findBar.querySelector("[data-find-n]") as HTMLElement;
  const hl = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  const Hl = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  let hits: Range[] = [];
  let hitAt = -1;
  let findKey = "";
  const findOpen = () => !findBar.classList.contains("hidden");
  function paintFind(scroll: boolean) {
    hl?.delete("ib-find-cur");
    findN.textContent = findInput.value ? `${hits.length ? hitAt + 1 : 0}/${hits.length}` : "";
    const cur = hits[hitAt];
    if (!cur || !Hl || !hl) return;
    hl.set("ib-find-cur", new Hl(cur));
    if (!scroll) return;
    const box = stageEl.querySelector(".ib-stage-scroll") as HTMLElement | null;
    if (!box) return;
    const r = cur.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (r.top < b.top + 48 || r.bottom > b.bottom - 24) box.scrollTop += r.top - b.top - b.height / 3;
  }
  /** 본문을 다시 훑는다. keep = 지금 위치 근처를 유지(다시 그린 뒤) */
  function runFind(keep: boolean) {
    hl?.delete("ib-find");
    const prev = hitAt;
    hits = [];
    hitAt = -1;
    const q = findInput.value.toLowerCase();
    const root = stageEl.querySelector(".ib-stage-scroll");
    if (q && root) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
        const t = n.data.toLowerCase();
        for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + q.length)) {
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + q.length);
          hits.push(r);
        }
      }
    }
    if (hits.length) {
      hitAt = keep ? Math.min(Math.max(prev, 0), hits.length - 1) : 0;
      if (Hl && hl) hl.set("ib-find", new Hl(...hits));
    }
    paintFind(!keep);
  }
  function stepFind(d: 1 | -1) {
    if (!hits.length) return;
    hitAt = (hitAt + d + hits.length) % hits.length;
    paintFind(true);
  }
  function closeFind() {
    findBar.classList.add("hidden");
    hl?.delete("ib-find");
    hl?.delete("ib-find-cur");
    hits = [];
    hitAt = -1;
  }
  function openFind(): boolean {
    if (!(active && open)) return false;
    findBar.classList.remove("hidden");
    findInput.focus();
    findInput.select();
    if (findInput.value) runFind(true);
    return true;
  }
  findInput.addEventListener("input", () => runFind(false));
  findInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); return; }
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
  });
  findBar.addEventListener("mousedown", (e) => { if (e.target !== findInput) e.preventDefault(); });
  findBar.addEventListener("click", (e) => {
    const a = ((e.target as HTMLElement).closest("[data-find]") as HTMLElement | null)?.dataset.find;
    if (a === "close") closeFind();
    else if (a) { stepFind(a === "prev" ? -1 : 1); findInput.focus(); }
  });

  stageEl.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest("a[href]") as HTMLAnchorElement | null;
    if (!a) return;
    e.preventDefault();
    if (/^https?:\/\//.test(a.href)) opts.openExternal(a.href);
  });

  const visible = (): Entry[] => {
    if (!st) return [];
    return st.entries.filter((e) => {
      if (e.chs.every((c) => chOff.has(c))) return false;
      if (filter === "unread" && !e.unread) return false;
      if (filter === "direct" && !e.direct) return false;
      if (filter === "handled" && !e.handled) return false;
      if (query && !`${e.title} ${e.from} ${e.parts.map((p) => p.name).join(" ")}`.toLowerCase().includes(query)) return false;
      return true;
    });
  };
  const selected = (): Entry | null => st?.entries.find((e) => e.id === selId) ?? null;
  const sentVisible = (): Entry[] => (st?.sent ?? []).filter((e) =>
    !e.chs.every((c) => chOff.has(c))
    && (!query || `${e.title} ${(e.to ?? []).join(" ")} ${e.parts.map((p) => p.name).join(" ")}`.toLowerCase().includes(query)));
  const sentMode = () => tab === "mail" && filter === "sent";
  const pickSent = (id: string | null) => { sentSel = id; setOpen(id != null); renderList(); renderStage(); };
  const qaVisible = (): QaItem[] => (st?.qa ?? []).filter((q) => !query || `${q.question} ${q.from} ${q.answer ?? ""} ${q.by ?? ""}`.toLowerCase().includes(query));
  const firstLine = (t: string) => (t || "").split("\n").map((l) => l.trim()).find(Boolean)?.replace(/[#*`>|]/g, "") ?? "";
  /** "이름 / 세션" → 이름 (세션) */
  const shortFrom = (f: string) => { const [who, ...rest] = String(f || "?").split(" / "); return rest.length ? `${who} (${rest.join(" / ")})` : who; };
  const qaStateHtml = (q: QaItem) => q.answering ? `<span class="ib-qa-state warn"><i class="ib-dot ib-dot-warn"></i>내 PC 가 답하는 중</span>`
    : q.answer != null ? `<span class="ib-qa-state ok"><i class="ib-dot ib-dot-ok"></i>답 옴${q.by ? ` · ${esc(shortFrom(q.by))}` : ""}</span>`
      : `<span class="ib-qa-state off"><i class="ib-dot ib-dot-off"></i>답 기다리는 중</span>`;

  function select(id: string | null) {
    if (sentMode()) filter = "all"; // 받은 지시서를 열 때(알림의 "보기" 등)
    selId = id;
    pickedCard = null;
    setOpen(id != null);
    const e = selected();
    if (e?.unread) void api.markRead(e.id);
    renderList();
    renderStage();
    void loadSessions();
  }

  // ── 그리기: 목록 ──
  function renderList() {
    if (!st) return;
    const waitingQa = st.qa.filter((q) => q.mine && !q.answer).length;
    $l("[data-ib-tabs]").innerHTML = (["mail", "qa"] as const).map((k) =>
      `<button type="button" role="tab" aria-selected="${tab === k}" class="${tab === k ? "on" : ""}" data-tab="${k}">${k === "mail" ? "지시서" : "질문·답"}${k === "qa" && waitingQa ? `<span class="ib-tab-n" title="답 기다리는 내 질문">${waitingQa}</span>` : ""}</button>`).join("");
    $l("[data-ib-tabs]").querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => {
      b.onclick = () => {
        tab = b.dataset.tab as typeof tab;
        if (tab === "qa") void api.qaRefresh();
        setOpen(tab === "qa" || (sentMode() ? sentSel : selId) != null);
        renderList();
        renderStage();
      };
    });
    $l("[data-ib-markall]").classList.toggle("hidden", tab === "qa" || sentMode());
    $l("[data-ib-filters]").classList.toggle("hidden", tab === "qa");
    $l("[data-ib-chs]").classList.toggle("hidden", tab === "qa");
    $l<HTMLInputElement>("[data-ib-q]").placeholder = tab === "qa" ? "질문·답 검색" : sentMode() ? "제목·받는 사람 검색" : "제목·보낸 사람 검색";
    const counts: Record<Filter, number> = {
      all: st.entries.length,
      unread: st.entries.filter((e) => e.unread).length,
      direct: st.entries.filter((e) => e.direct).length,
      handled: st.entries.filter((e) => e.handled).length,
      sent: (st.sent ?? []).length,
    };
    const F: Array<[Filter, string]> = [["all", "전체"], ["unread", "안 읽음"], ["direct", "나에게"], ["handled", "처리됨"], ["sent", "보냄"]];
    $l("[data-ib-filters]").innerHTML = F.map(([k, label]) =>
      `<button type="button" role="radio" aria-checked="${filter === k}" class="${filter === k ? "on" : ""}" data-f="${k}">${label}<span>${counts[k]}</span></button>`).join("");
    $l("[data-ib-filters]").querySelectorAll<HTMLButtonElement>("[data-f]").forEach((b) => {
      b.onclick = () => {
        const was = sentMode();
        filter = b.dataset.f as Filter;
        if (was !== sentMode()) { setOpen((sentMode() ? sentSel : selId) != null); renderStage(); }
        renderList();
        $l(`[data-ib-filters] [data-f="${filter}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      };
    });
    const shownChs = CHANNELS.filter((c) => st!.prefs.channels.includes(c) || (sentMode() ? st!.sent : st!.entries).some((e) => e.chs.includes(c)));
    $l("[data-ib-chs]").innerHTML = shownChs.length
      ? `<span class="ib-chfilter-label">채널</span>` + shownChs.map((c) =>
        `<button type="button" aria-pressed="${!chOff.has(c)}" class="ib-chbtn ${chOff.has(c) ? "" : "on"}" data-c="${c}"><i class="ib-dot ib-dot-${c}"></i>${c}</button>`).join("")
      : "";
    $l("[data-ib-chs]").querySelectorAll<HTMLButtonElement>("[data-c]").forEach((b) => {
      b.onclick = () => { const c = b.dataset.c as Channel; chOff.has(c) ? chOff.delete(c) : chOff.add(c); renderList(); };
    });

    // 설정 안내
    const setup = $l("[data-ib-setup]");
    const need = st.conn === "unconfigured" ? "수신함 서버를 먼저 설정해 주세요." :
      !st.prefs.name.trim() || !st.prefs.channels.length ? "이름과 받을 채널을 정해 주세요." : "";
    setup.classList.toggle("hidden", !need);
    if (need) {
      setup.innerHTML = `<p>${need}</p><button type="button" class="primary" data-ib-open-settings>설정 열기</button>`;
      (setup.querySelector("[data-ib-open-settings]") as HTMLButtonElement).onclick = () => opts.openSettings();
    }

    const ul = $l<HTMLUListElement>("[data-ib-list]");
    const top = ul.scrollTop;
    if (tab === "qa") {
      const items = qaVisible();
      ul.innerHTML = items.length
        ? items.map((q) => `
        <li role="option" aria-selected="${q.id === qaSel}">
          <button type="button" class="ib-row${q.id === qaSel ? " sel" : ""}" data-qa="${esc(q.id)}">
            <span class="ib-row-top">
              <span class="ib-row-title">${esc(firstLine(q.question) || "(빈 질문)")}</span>
              <span class="ib-row-ago">${ago(q.at)}</span>
            </span>
            <span class="ib-row-meta">
              <span class="ib-row-from">${esc(shortFrom(q.from))}</span><span class="ib-qa-arrow" aria-label="에서">→</span>${chip(q.to)}
              ${qaStateHtml(q)}
            </span>
          </button>
        </li>`).join("")
        : `<li class="ib-empty">${st.qaError ? esc(st.qaError) : query ? "이 조건에 맞는 질문이 없습니다" : "최근 3일 동안 오간 질문이 없습니다.<br>아래 입력칸이나 Claude 카드의 ask_channel 로 다른 팀에 물어볼 수 있습니다."}</li>`;
      ul.scrollTop = top;
      ul.querySelectorAll<HTMLButtonElement>("[data-qa]").forEach((b) => { b.onclick = () => { qaSel = b.dataset.qa!; setOpen(true); renderList(); renderStage(); void loadSessions(); }; });
    } else if (sentMode()) {
      const items = sentVisible();
      ul.innerHTML = items.length
        ? items.map((e) => `
        <li role="option" aria-selected="${e.id === sentSel}">
          <button type="button" class="ib-row${e.id === sentSel ? " sel" : ""}" data-sent="${esc(e.id)}">
            <span class="ib-row-top">
              ${e.bundle ? `<span class="ib-bundle-ico" title="묶음">${icons.layers(13)}</span>` : ""}
              <span class="ib-row-title">${esc(e.bundle ? `${e.title} (${e.parts.length}건)` : e.title)}</span>
              <span class="ib-row-ago">${ago(e.at)}</span>
            </span>
            <span class="ib-row-meta">
              ${e.chs.map(chip).join("")}
              ${e.to?.length ? `<span class="ib-row-from">→ ${esc(e.to.join(", "))}</span>` : e.direct ? `<span class="ib-tag">골라 보냄</span>` : ""}
              ${e.handled ? `<span class="ib-row-done">${icons.check(11)}${esc(e.handled.by)}</span>` : ""}
            </span>
          </button>
        </li>`).join("")
        : `<li class="ib-empty">${st.loading ? "불러오는 중…" : query ? "이 조건에 맞는 지시서가 없습니다" : "최근 30일 동안 보낸 지시서가 없습니다"}</li>`;
      ul.scrollTop = top;
      ul.querySelectorAll<HTMLButtonElement>("[data-sent]").forEach((b) => { b.onclick = () => pickSent(b.dataset.sent!); });
    } else {
    const list = visible();
    ul.innerHTML = list.length
      ? list.map((e) => `
        <li role="option" aria-selected="${e.id === selId}">
          <button type="button" class="ib-row${e.id === selId ? " sel" : ""}${e.unread ? " unread" : ""}" data-id="${esc(e.id)}" draggable="true" title="Claude 카드에 끌어 놓으면 넣기 · ⌘ 누른 채 놓으면 실행">
            <span class="ib-row-top">
              ${e.unread ? `<i class="ib-unread" aria-label="안 읽음"></i>` : ""}
              ${e.bundle ? `<span class="ib-bundle-ico" title="묶음">${icons.layers(13)}</span>` : ""}
              <span class="ib-row-title">${esc(e.bundle ? `${e.title} (${e.parts.length}건)` : e.title)}</span>
              <span class="ib-row-ago">${ago(e.at)}</span>
            </span>
            <span class="ib-row-meta">
              ${e.chs.map(chip).join("")}
              ${e.from ? `<span class="ib-row-from">${esc(e.from)}</span>` : ""}
              ${e.direct ? `<span class="ib-tag">나에게</span>` : ""}
              ${e.handled ? `<span class="ib-row-done">${icons.check(11)}${esc(e.handled.by)}</span>` : ""}
            </span>
          </button>
        </li>`).join("")
      : `<li class="ib-empty">${st.loading ? "불러오는 중…" : st.listError ? `목록을 읽지 못했습니다: ${esc(st.listError)}` : st.entries.length ? "이 조건에 맞는 지시서가 없습니다" : "최근 3일 동안 받은 지시서가 없습니다"}</li>`;
    ul.scrollTop = top;
    ul.querySelectorAll<HTMLButtonElement>("[data-id]").forEach((b) => {
      b.onclick = () => select(b.dataset.id!);
      b.ondragstart = (ev) => {
        if (!ev.dataTransfer) return;
        ev.dataTransfer.setData(INBOX_DND_TYPE, b.dataset.id!);
        ev.dataTransfer.effectAllowed = "copy";
        // 끄는 동안 미리보기 창이 아래 카드를 가리지 않게
        opts.stageHost.classList.add("is-dnd");
      };
      b.ondragend = () => opts.stageHost.classList.remove("is-dnd");
    });
    }

    const dotCls = st.conn === "online" ? "ok" : st.conn === "connecting" ? "warn" : st.conn === "unconfigured" || st.conn === "hidden" ? "off" : "err";
    const connText = st.conn === "hidden" ? "숨김 · 다른 사람에게 안 보임 · 1분마다 확인"
      : st.conn === "online"
      ? `연결됨${st.prefs.channels.length ? ` · ${st.prefs.channels.join(", ")} 받는 중` : ""}`
      : st.conn === "connecting" ? "연결하는 중…"
        : st.conn === "unconfigured" ? "서버 설정 필요"
          : st.conn === "error" ? `연결 안 됨${st.connError ? ` · ${st.connError}` : ""}` : "연결 끊김 · 사내망·VPN 확인";
    const online = st.conn === "online";
    if (!online) presOpen = false;
    const canHide = st.conn !== "unconfigured";
    const hideBtn = canHide
      ? `<button type="button" class="icon ghost ib-hide-btn" data-ib-hide aria-pressed="${st.prefs.hidden}" title="${st.prefs.hidden ? "다시 보이기 (접속자 목록에 오르고 실시간 알림을 받습니다)" : "숨김 (다른 사람 접속자 목록에서 빠집니다)"}" aria-label="${st.prefs.hidden ? "다시 보이기" : "숨김으로 바꾸기"}">${st.prefs.hidden ? icons.eyeOff(13) : icons.eye(13)}</button>`
      : "";
    $l("[data-ib-foot]").innerHTML = hideBtn + `<i class="ib-dot ib-dot-${dotCls}"></i><span class="ib-foot-text" title="${esc(connText)}">${esc(connText)}</span>${online ? `<button type="button" class="ib-foot-count" aria-expanded="${presOpen}" data-ib-pres-toggle>접속 ${st.presence.length}명</button>` : ""}`;
    const hideEl = $l<HTMLButtonElement>("[data-ib-hide]");
    if (hideEl) hideEl.onclick = () => void api.setPrefs({ hidden: !st!.prefs.hidden });
    const toggle = $l<HTMLButtonElement>("[data-ib-pres-toggle]");
    if (toggle) toggle.onclick = () => { presOpen = !presOpen; renderList(); };
    // 접속자 목록: 나를 맨 위, 그다음 일하는 중 → 이름순
    const pres = $l("[data-ib-pres]");
    pres.classList.toggle("hidden", !presOpen);
    if (presOpen) {
      const rank = (p: Person) => (p.mine ? 0 : p.state === "working" ? 1 : p.state === "idle" ? 2 : 3);
      const people = [...st.presence].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "ko"));
      const stText = (p: Person) => (p.state === "working" ? "일하는 중" : p.state === "away" ? "자리 비움" : "쉬는 중");
      pres.innerHTML = `<div class="ib-pres-head">접속자 ${people.length}명<button type="button" class="icon ghost" data-ib-pres-close aria-label="접속자 닫기">${icons.close(12)}</button></div>
        <ul>${people.map((p) => `<li title="${esc(`${p.name}${p.version ? ` · ${p.version}` : ""}`)}">
          <i class="ib-dot ib-dot-${p.state === "working" ? "warn" : p.state === "away" ? "off" : "ok"}" aria-hidden="true"></i>
          <span class="ib-pres-name">${esc(p.name)}${p.mine ? " <small>(나)</small>" : ""}</span>
          <span class="ib-pres-chs">${p.channels.length === CHANNELS.length ? `<span class="ib-ch">전체</span>` : p.channels.map(chip).join("")}</span>
          <span class="ib-pres-state">${stText(p)}</span>
        </li>`).join("")}</ul>`;
      ($l("[data-ib-pres-close]") as HTMLButtonElement).onclick = () => { presOpen = false; renderList(); };
    }
  }

  // ── 그리기: 미리보기 ──
  function recommended(e: Entry): string | null {
    const last = e.chs.map((c) => st?.prefs.lastCwdByChannel[c]).find(Boolean);
    const hit = last && sessions.find((s) => s.cwd === last);
    if (hit) return hit.cardId;
    return sessions.find((s) => s.status !== "running")?.cardId ?? sessions[0]?.cardId ?? null;
  }
  function renderStage() {
    renderStageBody();
    const key = `${tab}:${tab === "qa" ? qaSel : sentMode() ? `s:${sentSel}` : selId}`;
    if (findOpen()) runFind(key === findKey);
    findKey = key;
    const x = stageEl.querySelector("[data-ib-close]") as HTMLButtonElement | null;
    if (x) x.onclick = () => setOpen(false);
  }
  function renderStageBody() {
    if (tab === "qa") return renderQaStage();
    if (sentMode()) return renderSentStage();
    const e = selected();
    if (!e) {
      stageEl.innerHTML = `<div class="ib-stage-empty">${icons.inbox(28)}<p>${st?.entries.length ? "왼쪽에서 지시서를 고르세요" : "받은 지시서가 여기에 보입니다"}</p></div>`;
      return;
    }
    const rec = recommended(e);
    const cur = pickedCard && sessions.some((s) => s.cardId === pickedCard) ? pickedCard : rec;
    const ordered = [...sessions].sort((a, b) => (b.cardId === rec ? 1 : 0) - (a.cardId === rec ? 1 : 0));
    const strip = (t: string) => t.replace(/^---[\s\S]*?---\s*/, "").replace(/^\s*#{1,6}\s+.*(\r?\n|$)/, "");
    const body = e.bundle
      ? e.parts.map((p) => `<section class="ib-part"><h2 class="ib-part-head">${chip(p.ch)}<span>${esc(p.title)}</span><code>${esc(p.name)}</code></h2><div class="msg-body md">${renderMarkdown(strip(p.text))}</div></section>`).join("")
      : `<div class="msg-body md">${renderMarkdown(strip(e.parts[0].text))}</div>`;
    const path = e.bundle ? `묶음 · ${e.parts.map((p) => `${p.ch}/${p.name}`).join(", ")}` : `inbox/${e.parts[0].ch}/${e.parts[0].name}`;
    stageEl.innerHTML = `
      <div class="ib-stage-bar"><code title="${esc(path)}">${esc(path)}</code><button type="button" class="icon ghost ib-copy" data-ib-copy title="전체 복사" aria-label="전체 복사">${icons.copy(14)}</button><button type="button" class="icon ghost ib-close" data-ib-close title="닫기 (Esc)" aria-label="닫기">${icons.close(14)}</button></div>
      <div class="ib-stage-scroll">
        <article class="ib-doc">
          <h1 class="ib-doc-title">${esc(e.bundle ? `묶음 · ${e.title}` : e.title)}</h1>
          <div class="ib-doc-meta">
            ${e.from ? `<span class="ib-avatar" aria-hidden="true">${esc(e.from.slice(0, 1))}</span><b>${esc(e.from)}</b><span aria-hidden="true">·</span>` : ""}
            ${e.chs.map(chip).join("")}<span aria-hidden="true">·</span><span>${clock(e.at)}</span>
            ${e.direct ? `<span class="ib-tag">나에게만 보냄</span>` : ""}
          </div>
          ${e.handled ? `<div class="ib-handled" role="status">${icons.check(14)}<span>처리됨 · ${esc(howText(e.handled))}</span></div>` : ""}
          ${body}
        </article>
      </div>
      <div class="ib-deliver">
        <div class="ib-deliver-label">넣을 Claude 세션${sessions.length ? "" : " · 보드에 열린 Claude 카드가 없습니다"}</div>
        ${sessions.length ? `<div class="ib-sessions" role="radiogroup" aria-label="넣을 Claude 세션">${ordered.map((s) => `
          <button type="button" role="radio" aria-checked="${s.cardId === cur}" class="ib-sess${s.cardId === cur ? " on" : ""}" data-card="${esc(s.cardId)}">
            <i class="ib-dot ib-dot-${s.status === "running" ? "warn" : "ok"}"></i>
            <span class="ib-sess-text"><b>${esc(s.title)}${s.cardId === rec ? `<em>추천</em>` : ""}</b><small>${esc(s.cwd.replace(/^\/Users\/[^/]+/, "~"))} · ${sessionState(s.status)}</small></span>
          </button>`).join("")}</div>` : ""}
        <div class="ib-actions">
          <button type="button" class="ib-run" data-ib-run title="입력칸에 넣고 바로 보냅니다" ${cur ? "" : "disabled"}>${icons.play(13)}실행</button>
          <button type="button" class="ib-put" data-ib-put title="입력칸에만 넣습니다" ${cur ? "" : "disabled"}>넣기만</button>
          <span data-ib-linked class="ib-linked">${linkedHtml(e.id)}</span>
        </div>
      </div>`;
    stageEl.querySelectorAll<HTMLButtonElement>("[data-card]").forEach((b) => {
      b.onclick = () => { pickedCard = b.dataset.card!; renderStage(); };
      b.onmouseenter = () => markTarget(b.dataset.card!);
      b.onmouseleave = () => markTarget(cur);
    });
    markTarget(cur);
    (stageEl.querySelector("[data-ib-run]") as HTMLButtonElement).onclick = () => void deliver(true);
    (stageEl.querySelector("[data-ib-put]") as HTMLButtonElement).onclick = () => void deliver(false);
    (stageEl.querySelector("[data-ib-linked]") as HTMLElement).onclick = (ev) => {
      const b = (ev.target as HTMLElement).closest("button");
      if (!b) return;
      if (b.dataset.ibTask) return opts.openTask(b.dataset.ibTask);
      const goal = requestText(e.parts);
      const start = () => opts.delegate({
        goal,
        cwd: e.chs.map((c) => st?.prefs.lastCwdByChannel[c]).find(Boolean),
        origin: { kind: "inbox", entryId: e.id, channel: e.chs.join(", "), title: e.title, from: e.from, text: goal, at: e.at, ...(e.chs[0] ? { replyTo: e.chs[0] } : {}) },
      });
      // 다른 사람이 이미 실행했으면 같은 일을 두 번 하지 않게 먼저 묻는다
      const by = e.handled?.how === "run" && e.handled.by !== st?.me ? e.handled.by : "";
      if (!by) return start();
      void askFsConfirm({ title: t("inbox.takenTitle"), body: t("inbox.takenConfirm", { by }), okLabel: t("inbox.delegate"), cancelLabel: t("files.dialogCancel") }).then((ok) => { if (ok) start(); });
    };
    (stageEl.querySelector("[data-ib-copy]") as HTMLButtonElement).onclick = () =>
      void copyText(e.parts.map((p) => p.text.trim()).join("\n\n")).then((ok) =>
        showToast(ok ? "복사했습니다" : "복사하지 못했습니다", ok ? "ok" : "error"));
  }

  function linkedHtml(entryId: string): string {
    const e = st?.entries.find((x) => x.id === entryId);
    // 업무 결과 보고는 새로 맡길 일이 아니다
    if (e?.parts.some((p) => isTaskResult(p.text))) return "";
    const x = opts.linkedTask(entryId);
    return x
      ? `<button type="button" class="ib-put" data-ib-task="${esc(x.id)}" title="${esc(t("inbox.linkedOpen"))}">${icons.bot(13)}${esc(t("inbox.linked", { status: x.status }))}</button>`
      : `<button type="button" class="ib-put" title="${esc(t("inbox.delegateTip"))}">${icons.bot(13)}${esc(t("inbox.delegate"))}</button>`;
  }

  function renderSentStage() {
    const e = st?.sent.find((x) => x.id === sentSel) ?? null;
    markTarget(null);
    if (!e) {
      stageEl.innerHTML = `<div class="ib-stage-empty">${icons.inbox(28)}<p>왼쪽에서 보낸 지시서를 고르세요</p></div>`;
      return;
    }
    const strip = (t: string) => t.replace(/^---[\s\S]*?---\s*/, "").replace(/^\s*#{1,6}\s+.*(\r?\n|$)/, "");
    const body = e.bundle
      ? e.parts.map((p) => `<section class="ib-part"><h2 class="ib-part-head">${chip(p.ch)}<span>${esc(p.title)}</span><code>${esc(p.name)}</code></h2><div class="msg-body md">${renderMarkdown(strip(p.text))}</div></section>`).join("")
      : `<div class="msg-body md">${renderMarkdown(strip(e.parts[0].text))}</div>`;
    const path = e.bundle ? `묶음 · ${e.parts.map((p) => `${p.ch}/${p.name}`).join(", ")}` : `inbox/${e.parts[0].ch}/${e.parts[0].name}`;
    stageEl.innerHTML = `
      <div class="ib-stage-bar"><code title="${esc(path)}">${esc(path)}</code><button type="button" class="icon ghost ib-copy" data-ib-copy title="전체 복사" aria-label="전체 복사">${icons.copy(14)}</button><button type="button" class="icon ghost ib-close" data-ib-close title="닫기 (Esc)" aria-label="닫기">${icons.close(14)}</button></div>
      <div class="ib-stage-scroll">
        <article class="ib-doc">
          <h1 class="ib-doc-title">${esc(e.bundle ? `묶음 · ${e.title}` : e.title)}</h1>
          <div class="ib-doc-meta">
            ${e.chs.map(chip).join("")}<span aria-hidden="true">·</span><span>${clock(e.at)}</span>
            ${e.to?.length ? `<span aria-hidden="true">·</span><span>받는 사람 <b>${esc(e.to.join(", "))}</b></span>` : e.direct ? `<span class="ib-tag">골라 보냄</span>` : ""}
          </div>
          ${e.handled ? `<div class="ib-handled" role="status">${icons.check(14)}<span>처리됨 · ${esc(howText(e.handled))}</span></div>` : ""}
          ${body}
        </article>
      </div>`;
    (stageEl.querySelector("[data-ib-copy]") as HTMLButtonElement).onclick = () =>
      void copyText(e.parts.map((p) => p.text.trim()).join("\n\n")).then((ok) =>
        showToast(ok ? "복사했습니다" : "복사하지 못했습니다", ok ? "ok" : "error"));
  }

  function renderQaStage() {
    if (!st) return;
    const q = st.qa.find((x) => x.id === qaSel) ?? null;
    const answerers = (c: Channel) => st!.presence.filter((p) => !p.mine && p.answers.includes(c)).length;
    const canAsk = st.conn === "online";
    const thread = !q
      ? `<div class="ib-stage-empty">${icons.inbox(28)}<p>왼쪽에서 질문을 고르거나, 아래에서 다른 팀에 물어보세요</p></div>`
      : `<div class="ib-stage-scroll"><div class="ib-thread">
          <article class="ib-bubble">
            <span class="ib-bubble-ico ib-ch-${esc(q.to)}" aria-hidden="true">Q</span>
            <div class="ib-bubble-body">
              <div class="ib-bubble-meta"><b>${esc(shortFrom(q.from))}</b> → ${chip(q.to)} · ${clock(q.at)}${q.mine ? ` <span class="ib-tag">내 질문</span>` : ""}</div>
              <div class="ib-bubble-text msg-body md">${renderMarkdown(q.question)}</div>
            </div>
          </article>
          ${q.answer != null ? `
          <article class="ib-bubble">
            <span class="ib-bubble-ico ib-ch-${esc(q.to)}" aria-hidden="true">A</span>
            <div class="ib-bubble-body">
              <div class="ib-bubble-meta"><b>${esc(shortFrom(q.by ?? "?"))}</b>${q.answeredAt ? ` · ${clock(q.answeredAt)}` : ""}</div>
              <div class="ib-bubble-text msg-body md">${renderMarkdown(q.answer)}</div>
              <div class="ib-bubble-actions">
                ${sessions.length ? `<select data-qa-card aria-label="넣을 Claude 세션">${sessions.map((s) => `<option value="${esc(s.cardId)}">${esc(s.title)} · ${esc(s.cwd.replace(/^\/Users\/[^/]+/, "~"))}</option>`).join("")}</select>
                <button type="button" class="ib-put" data-qa-put>Claude 세션에 넣기</button>` : `<span class="ib-actions-hint">보드에 Claude 카드를 열면 답을 세션에 넣을 수 있습니다</span>`}
              </div>
            </div>
          </article>` : `<div class="ib-qa-wait">${q.answering ? "이 PC 가 답할 폴더의 코드를 읽고 답하는 중입니다…" : `답을 기다리는 중 · 지금 ${q.to} 에 답할 PC ${answerers(q.to)}대${answerers(q.to) ? "" : " (켜지면 서버가 맡아 둔 질문에 답합니다, 24시간)"}`}</div>`}
        </div></div>`;
    stageEl.innerHTML = `
      <div class="ib-stage-bar"><span>${q ? `${esc(shortFrom(q.from))} → ${esc(q.to)} · 질문·답` : "질문·답"}</span><span>다른 팀 PC 의 Claude 가 그 팀 코드를 읽고 답합니다</span><button type="button" class="icon ghost ib-close" data-ib-close title="닫기 (Esc)" aria-label="닫기">${icons.close(14)}</button></div>
      ${thread}
      <form class="ib-ask" data-qa-form>
        <div class="ib-ask-top">
          <span>새 질문</span>
          <label>받는 채널 <select data-qa-ch>${CHANNELS.map((c) => `<option value="${c}"${c === qaCh ? " selected" : ""}>${c}</option>`).join("")}</select></label>
          <span class="ib-ask-hint" data-qa-hint></span>
        </div>
        <div class="ib-ask-row">
          <label class="ib-ask-text"><span class="ib-sr">질문 내용</span><textarea rows="2" data-qa-text placeholder="무엇을 왜 묻는지, API·화면 이름을 구체적으로 쓰면 답이 정확해집니다" ${canAsk ? "" : "disabled"}>${esc(qaDraft)}</textarea></label>
          <button type="submit" class="primary" data-qa-send ${canAsk && qaDraft.trim() && !qaSending ? "" : "disabled"}>묻기</button>
        </div>
      </form>`;
    const hint = stageEl.querySelector("[data-qa-hint]") as HTMLElement;
    const paintHint = () => {
      const n = answerers(qaCh);
      hint.textContent = !canAsk ? (st!.conn === "hidden" ? "숨김 중에는 물을 수 없습니다" : "서버에 연결되어 있지 않습니다")
        : n ? `지금 ${qaCh} 에 답할 PC ${n}대` : `지금 ${qaCh} 에 답할 PC 가 없습니다 · 서버가 24시간 맡아 둡니다`;
    };
    paintHint();
    const ta = stageEl.querySelector("[data-qa-text]") as HTMLTextAreaElement;
    const sendBtn = stageEl.querySelector("[data-qa-send]") as HTMLButtonElement;
    (stageEl.querySelector("[data-qa-ch]") as HTMLSelectElement).onchange = (ev) => { qaCh = (ev.target as HTMLSelectElement).value as Channel; paintHint(); };
    if (qaDraft) growField(ta, 220);
    ta.oninput = () => { qaDraft = ta.value; growField(ta, 220); sendBtn.disabled = !canAsk || !qaDraft.trim() || qaSending; };
    ta.onkeydown = (ev) => { if (sends(ev)) { ev.preventDefault(); if (!ev.repeat) (stageEl.querySelector("[data-qa-form]") as HTMLFormElement).requestSubmit(); } };
    (stageEl.querySelector("[data-qa-form]") as HTMLFormElement).onsubmit = async (ev) => {
      ev.preventDefault();
      if (!qaDraft.trim() || qaSending) return;
      qaSending = true;
      sendBtn.disabled = true;
      // The field is free for the next question at once; what did not get there comes back in front of it.
      const asked = qaDraft.trim();
      qaDraft = ta.value = "";
      growField(ta, 220);
      const r = await api.ask(qaCh, asked).catch((e: unknown) => ({ error: String((e as Error)?.message ?? e) }));
      qaSending = false;
      if ("error" in r) { qaDraft = [asked, qaDraft].filter((x) => x.trim()).join("\n\n"); showToast("질문을 보내지 못했습니다", "error", { detail: r.error }); renderQaStage(); return; }
      if (r.id) qaSel = r.id;
      showToast(`${qaCh} 채널에 물었습니다`, "ok", { detail: r.result });
      renderList();
      renderQaStage();
    };
    const put = stageEl.querySelector("[data-qa-put]") as HTMLButtonElement | null;
    const pick = stageEl.querySelector("[data-qa-card]") as HTMLSelectElement | null;
    if (pick) { pick.onchange = () => markTarget(pick.value); markTarget(pick.value); } else markTarget(null);
    if (put && q && pick) put.onclick = async () => {
      const card = pick.value;
      const text = `[${q.to} 채널 답변 · ${q.by ?? "?"}] 질문: ${firstLine(q.question)}\n\n${q.answer ?? ""}`;
      const r = await api.deliverText(card, text, false);
      if ("error" in r) return showToast("세션에 넣지 못했습니다", "error", { detail: r.error });
      showToast("답을 세션 입력칸에 넣었습니다", "ok");
      setOpen(false);
      opts.focusCard(card);
    };
  }

  async function deliver(run: boolean) {
    const e = selected();
    if (!e) return;
    const card = pickedCard && sessions.some((s) => s.cardId === pickedCard) ? pickedCard : recommended(e);
    if (!card) return showToast("넣을 Claude 세션이 없습니다", "error");
    await deliverTo(e.id, card, run);
  }
  async function deliverTo(entryId: string, card: string, run: boolean) {
    if (!sessions.some((s) => s.cardId === card)) sessions = await api.sessions();
    const r = await api.deliver(entryId, card, run);
    if ("error" in r) return showToast("지시서를 넣지 못했습니다", "error", { detail: r.error });
    const name = sessions.find((s) => s.cardId === card)?.title ?? "세션";
    showToast(`${name} 세션에 ${run ? "넣고 실행했습니다" : "넣었습니다"}`, "ok", { detail: "팀에 처리했다고 알렸습니다" });
    setOpen(false);
    opts.focusCard(card);
  }

  async function loadSessions() {
    sessions = await api.sessions();
    if (active) renderStage();
  }

  // ── 상태 받기 ──
  let inboxLoaded = false;
  function apply(next: State) {
    const knownIds = new Set((st?.entries ?? []).map((e) => e.id));
    const arrived = inboxLoaded ? next.entries.filter((e) => !knownIds.has(e.id)).map((e) => e.id) : [];
    inboxLoaded = true;
    st = next;
    opts.onBadge(next.entries.filter((e) => e.unread).length);
    if (selId && !next.entries.some((e) => e.id === selId)) selId = null;
    if (sentSel && !(next.sent ?? []).some((e) => e.id === sentSel)) sentSel = null;
    renderList();
    if (arrived.length) announceArrival(arrived);
    if (active) renderStage();
    settingsRenderers.forEach((f) => f());
  }
  /** New items glow in on the list, and the rail icon sends a ripple. */
  function announceArrival(ids: string[]) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const id of ids) {
      const row = $l<HTMLElement>("[data-ib-list]").querySelector<HTMLElement>(`.ib-row[data-id="${CSS.escape(id)}"]`);
      row?.classList.add("ib-new");
      window.setTimeout(() => row?.classList.remove("ib-new"), 1800);
    }
    const rail = document.querySelector<HTMLElement>('.rail-btn[data-nav="inbox"]');
    if (rail) {
      rail.classList.remove("is-ping");
      void rail.offsetWidth;
      rail.classList.add("is-ping");
      window.setTimeout(() => rail.classList.remove("is-ping"), 1500);
    }
  }
  api.onEvent((ev, data) => {
    if (ev === "state") apply(data as State);
    else if (ev === "toast") showToast(data.message, data.kind);
    else if (ev === "arrived") {
      showToast(`새 지시서: ${data.title}${data.from ? ` (${data.from})` : ""}`, "info", {
        action: { label: "보기", onClick: () => { tab = "mail"; opts.show(); select(data.id); } },
      });
    }
  });
  void api.state().then(apply);
  // 다른 앱을 쓰다 Drift 로 돌아오면 목록을 다시 읽는다(잠자기·와이파이 끊김으로 소켓 알림을 놓쳤을 때를 메운다). 1분에 한 번까지
  window.addEventListener("focus", () => {
    if (!st || st.conn === "unconfigured" || Date.now() - st.checkedAt < 60_000) return;
    void api.refresh();
  });

  // ── 키보드: ↑↓ 이동 (실행·넣기만은 버튼으로만) ──
  window.addEventListener("keydown", (ev) => {
    if (!active || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const t = ev.target as HTMLElement | null;
    const blocked = !!document.querySelector(".modal-backdrop:not(.hidden), .ib-modal");
    if (ev.key === "Escape" && open && !blocked && !t?.closest(".xterm")) { ev.preventDefault(); setOpen(false); return; }
    if (t && (t.closest("input, textarea, select, [contenteditable='true'], .xterm") || blocked)) return;
    if (tab === "qa") {
      const items = qaVisible();
      const k = items.findIndex((q) => q.id === qaSel);
      const go = (n?: QaItem) => { if (n) { qaSel = n.id; setOpen(true); renderList(); renderStage(); } };
      if (ev.key === "ArrowDown") { ev.preventDefault(); go(items[Math.min(items.length - 1, k + 1)]); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); go(items[Math.max(0, k - 1)]); }
      else if (ev.key === "/") { ev.preventDefault(); $l<HTMLInputElement>("[data-ib-q]").focus(); }
      return;
    }
    if (sentMode()) {
      const items = sentVisible();
      const k = items.findIndex((e) => e.id === sentSel);
      if (ev.key === "ArrowDown") { ev.preventDefault(); const n = items[Math.min(items.length - 1, k + 1)]; if (n) pickSent(n.id); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); const n = items[Math.max(0, k - 1)]; if (n) pickSent(n.id); }
      else if (ev.key === "/") { ev.preventDefault(); $l<HTMLInputElement>("[data-ib-q]").focus(); }
      return;
    }
    const list = visible();
    const i = list.findIndex((e) => e.id === selId);
    if (ev.key === "ArrowDown") { ev.preventDefault(); const n = list[Math.min(list.length - 1, i + 1)]; if (n) select(n.id); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); const n = list[Math.max(0, i - 1)]; if (n) select(n.id); }
    else if (ev.key === "/") { ev.preventDefault(); $l<HTMLInputElement>("[data-ib-q]").focus(); }
  });

  // ── 보내기 창 ──
  async function openSend(filePath: string) {
    if (!st) return;
    if (st.conn !== "online" && st.conn !== "hidden") {
      showToast("수신함 서버에 연결되어 있지 않습니다", "error", { detail: st.conn === "unconfigured" ? "설정 › 수신함에서 서버를 먼저 설정해 주세요" : "사내망·VPN 연결을 확인해 주세요" });
      return;
    }
    const r = await opts.readFile(filePath);
    if ("error" in r || r.kind !== "text" || typeof r.content !== "string") {
      showToast("파일을 읽지 못했습니다", "error", { detail: "error" in r ? r.error : "텍스트 파일이 아닙니다" });
      return;
    }
    const text0 = r.content;
    const name = baseName(filePath);
    const headLine = text0.replace(/^---[\s\S]*?---\s*/, "").split("\n").find((l) => /^#{1,6}\s/.test(l));
    const title0 = headLine ? headLine.replace(/^#+\s*/, "").trim() : name.replace(/\.md$/i, "");
    const chs = new Set<Channel>();
    let mode: "all" | "pick" = "all";
    const picked = new Set<string>();
    let q = "";

    const back = document.createElement("div");
    back.className = "ib-modal";
    back.innerHTML = `
      <section class="ib-dialog" role="dialog" aria-modal="true" aria-labelledby="ib-send-title">
        <header class="ib-dialog-head">
          <h2 id="ib-send-title">수신함으로 보내기</h2>
          <code>${esc(name)} · ${(new Blob([text0]).size / 1024).toFixed(1)}KB</code>
          <button type="button" class="icon ghost" data-x aria-label="닫기">${icons.close(14)}</button>
        </header>
        <div class="ib-dialog-body">
          <label class="ib-field"><span>받는 쪽 제목 <small>${headLine ? "— 첫 줄 “# 제목”에서 가져왔습니다" : "— 파일 이름에서 가져왔습니다"}</small></span>
            <input type="text" data-title value="${esc(title0)}" /></label>
          <fieldset class="ib-field"><legend>채널 <small>— 여러 개 고를 수 있습니다</small></legend><div class="ib-send-chs" data-chs></div></fieldset>
          <fieldset class="ib-field"><legend>받는 사람</legend>
            <div class="ib-seg ib-seg-inline" role="radiogroup" data-mode></div>
            <div class="ib-people hidden" data-people-box>
              <label class="ib-search">${icons.search(12)}<span class="ib-sr">접속자 검색</span><input type="search" data-pq placeholder="접속자 이름 검색" /><span data-pcount></span></label>
              <ul data-people></ul>
            </div>
          </fieldset>
          <details class="ib-peek"><summary>받는 쪽에 보일 내용 미리보기</summary><div class="msg-body md">${renderMarkdown(text0.slice(0, 4000))}</div></details>
        </div>
        <footer class="ib-dialog-foot">
          <span data-summary></span>
          <button type="button" class="ghost" data-cancel>취소</button>
          <button type="button" class="primary" data-send>${icons.paperPlane(13)}보내기</button>
        </footer>
      </section>`;
    document.body.append(back);
    const $d = <T extends HTMLElement>(s: string) => back.querySelector(s) as T;
    const close = () => { back.remove(); document.removeEventListener("keydown", onKey, true); };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.stopPropagation(); ev.preventDefault(); close(); } };
    document.addEventListener("keydown", onKey, true);
    back.addEventListener("pointerdown", (ev) => { if (ev.target === back) close(); });
    $d("[data-x]").onclick = close;
    $d("[data-cancel]").onclick = close;

    const listeners = (c: Channel) => st!.presence.filter((p) => !p.mine && p.channels.includes(c)).length;
    // 숨김이면 접속자 목록이 없어 "골라 보내기" 를 못 쓴다
    const hidden = st.conn === "hidden";
    function paint() {
      $d("[data-chs]").innerHTML = CHANNELS.map((c) => `
        <button type="button" aria-pressed="${chs.has(c)}" class="ib-send-ch ib-send-ch-${c}${chs.has(c) ? " on" : ""}" data-c="${c}">
          <b><i class="ib-dot ib-dot-${c}"></i>${c}</b><small>${hidden ? "숨김 중 · 받는 사람 모름" : `받는 사람 ${listeners(c)}명`}</small></button>`).join("");
      $d("[data-chs]").querySelectorAll<HTMLButtonElement>("[data-c]").forEach((b) => {
        b.onclick = () => { const c = b.dataset.c as Channel; chs.has(c) ? chs.delete(c) : chs.add(c); paint(); };
      });
      $d("[data-mode]").innerHTML = (["all", "pick"] as const).map((m) =>
        `<button type="button" role="radio" aria-checked="${mode === m}" class="${mode === m ? "on" : ""}" data-m="${m}"${m === "pick" && hidden ? ` disabled title="숨김 중에는 접속자 목록이 없어 고를 수 없습니다"` : ""}>${m === "all" ? "채널 전체" : "골라 보내기"}</button>`).join("");
      $d("[data-mode]").querySelectorAll<HTMLButtonElement>("[data-m]").forEach((b) => {
        b.onclick = () => { mode = b.dataset.m as "all" | "pick"; paint(); };
      });
      $d("[data-people-box]").classList.toggle("hidden", mode !== "pick");
      const people = st!.presence.filter((p) => !p.mine && (!chs.size || p.channels.some((c) => chs.has(c))) && (!q || p.name.toLowerCase().includes(q)));
      $d("[data-people]").innerHTML = people.length ? people.map((p) => `
        <li><button type="button" role="checkbox" aria-checked="${picked.has(p.id)}" class="ib-person${picked.has(p.id) ? " on" : ""}" data-p="${esc(p.id)}">
          <span class="ib-box">${picked.has(p.id) ? icons.check(11) : ""}</span>
          <span class="ib-person-name">${esc(p.name)}</span>${p.channels.map(chip).join("")}
          <span class="ib-person-state"><i class="ib-dot ib-dot-${p.state === "working" ? "warn" : p.state === "away" ? "off" : "ok"}"></i>${p.state === "working" ? "일하는 중" : p.state === "away" ? "자리 비움" : "쉬는 중"}</span>
        </button></li>`).join("") : `<li class="ib-empty">${chs.size ? "고른 채널을 받는 접속자가 없습니다" : "접속자가 없습니다"}</li>`;
      $d("[data-people]").querySelectorAll<HTMLButtonElement>("[data-p]").forEach((b) => {
        b.onclick = () => { const id = b.dataset.p!; picked.has(id) ? picked.delete(id) : picked.add(id); paint(); };
      });
      const pickedLive = [...picked].filter((id) => st!.presence.some((p) => p.id === id));
      $d("[data-pcount]").textContent = `${pickedLive.length}명 선택`;
      const list = [...chs];
      const n = list.reduce((a, c) => a + listeners(c), 0);
      $d("[data-summary]").innerHTML = (list.length
        ? `inbox/${list.join(", inbox/")}/ 에 저장 · ${mode === "all" ? (hidden ? "채널을 받는 사람 모두에게 알림" : `채널 전체 ${n}명에게 알림`) : `${pickedLive.length}명에게만 알림`}`
        : "채널을 하나 이상 고르세요") + "<br>같은 이름이 있으면 덮어씁니다";
      ($d("[data-send]") as HTMLButtonElement).disabled = !list.length || (mode === "pick" && !pickedLive.length);
    }
    $d<HTMLInputElement>("[data-pq]").addEventListener("input", (ev) => { q = (ev.target as HTMLInputElement).value.trim().toLowerCase(); paint(); });
    paint();
    $d<HTMLInputElement>("[data-title]").focus();

    $d("[data-send]").onclick = async () => {
      const btn = $d<HTMLButtonElement>("[data-send]");
      const title = $d<HTMLInputElement>("[data-title]").value.trim();
      let text = text0;
      if (title && title !== title0) {
        text = headLine ? text0.replace(headLine, `# ${title}`) : `# ${title}\n\n${text0}`;
      }
      btn.disabled = true;
      const to = mode === "pick" ? [...picked] : [];
      const res = await api.upload({ channels: [...chs], name, text, ...(to.length ? { to } : {}) });
      if (res?.error) { btn.disabled = false; return showToast("보내지 못했습니다", "error", { detail: res.error }); }
      close();
      const where = [...chs].map((c) => `inbox/${c}/`).join(", ");
      const missed = res.missed?.length ? ` · 못 받음(나감): ${res.missed.join(", ")}` : "";
      const failed = res.failed?.length ? ` · 실패: ${res.failed.join(" / ")}` : "";
      showToast(to.length ? `${(res.sent || []).join(", ") || "고른 사람"}에게 보냈습니다` : `${title || name} 을(를) 보냈습니다`,
        missed || failed ? "error" : "ok", { detail: `${where} 저장${missed}${failed}` });
    };
  }

  // ── 설정 › 수신함 ──
  function mountSettings(host: HTMLElement) {
    host.innerHTML = `
      <div class="ib-set settings-form">
        <div class="ib-set-conn" data-s-conn></div>
        <label><span>이름 <small>— 접속자 목록과 보낸 사람에 보입니다</small></span><input type="text" data-s-name maxlength="30" placeholder="예: 홍길동(AOS)" /></label>
        <fieldset class="ib-field"><legend>받을 채널 <small>— 고른 채널의 지시서만 수신함에 쌓입니다</small></legend><div class="ib-set-chs" data-s-chs></div></fieldset>
        <label><span>세션에 넣을 때 앞에 붙일 문장 <small>— {채널} 은 채널 이름으로 바뀝니다</small></span><textarea rows="3" data-s-prefix></textarea></label>
        <div class="ib-set-checks">
          <label class="ib-check"><input type="checkbox" data-s-notify />새 지시서가 오면 시스템 알림</label>
          <label class="ib-check"><input type="checkbox" data-s-badge />Dock 아이콘에 안 읽은 수 표시</label>
          <label class="ib-check"><input type="checkbox" data-s-hidden />숨김 — 다른 사람 접속자 목록에 나를 보이지 않기</label>
          <p class="ib-set-note">숨김이면 서버에 붙어 있지 않고 1분마다 지시서를 확인합니다. 실시간 알림, 접속자 목록, 나에게만 보낸 지시서는 꺼지고, 보내기·처리 알림 때만 잠깐 붙습니다.</p>
        </div>
        <div class="ib-set-answer">
          <div class="ib-set-sub">답할 폴더 <small>— 그 채널로 질문이 오면 이 PC 가 폴더 코드를 읽기만 해서 답합니다</small></div>
          <ul class="ib-set-folders" data-s-folders></ul>
          <div class="ib-set-row"><button type="button" class="ghost" data-s-folder-add>${icons.folderPlus(13)} 폴더 추가</button><span class="ib-set-note" data-s-folder-note></span></div>
        </div>
        <div class="ib-set-server">
          <div class="ib-set-sub">서버 <small data-s-source></small></div>
          <div class="ib-set-row ib-set-server-sum" data-s-sum>
            <span class="ib-set-url" data-s-sumurl></span>
            <button type="button" class="ghost" data-s-edit>수정</button>
          </div>
          <div class="ib-set-server-form" data-s-form>
            <label><span>주소</span><input type="url" data-s-url placeholder="https://… (사내 수신함 서버)" /></label>
            <label><span>토큰</span><input type="password" data-s-token autocomplete="off" /></label>
            <label><span>버전 <small>— 접속자 목록과 서버에 보낼 버전. 비우면 Drift 앱 버전</small></span><input type="text" data-s-version maxlength="40" autocomplete="off" /></label>
            <div class="ib-set-row"><button type="button" class="primary" data-s-save>저장하고 연결</button><button type="button" class="ghost" data-s-cancel>취소</button></div>
          </div>
        </div>
      </div>`;
    const $s = <T extends HTMLElement>(sel: string) => host.querySelector(sel) as T;
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let editingServer = false;
    const savePrefsSoon = (p: Record<string, unknown>) => { clearTimeout(saveTimer); saveTimer = setTimeout(() => void api.setPrefs(p), 400); };
    $s<HTMLInputElement>("[data-s-name]").addEventListener("input", (e) => savePrefsSoon({ name: (e.target as HTMLInputElement).value }));
    $s<HTMLTextAreaElement>("[data-s-prefix]").addEventListener("input", (e) => savePrefsSoon({ prefix: (e.target as HTMLTextAreaElement).value }));
    $s<HTMLInputElement>("[data-s-notify]").addEventListener("change", (e) => void api.setPrefs({ notify: (e.target as HTMLInputElement).checked }));
    $s<HTMLInputElement>("[data-s-badge]").addEventListener("change", (e) => void api.setPrefs({ badge: (e.target as HTMLInputElement).checked }));
    $s<HTMLInputElement>("[data-s-hidden]").addEventListener("change", (e) => void api.setPrefs({ hidden: (e.target as HTMLInputElement).checked }));
    $s("[data-s-save]").addEventListener("click", async () => {
      const r = await api.setServerConfig($s<HTMLInputElement>("[data-s-url]").value, $s<HTMLInputElement>("[data-s-token]").value, $s<HTMLInputElement>("[data-s-version]").value);
      if (r?.error) return showToast("서버 설정을 저장하지 못했습니다", "error", { detail: r.error });
      $s<HTMLInputElement>("[data-s-token]").value = "";
      editingServer = false;
      showToast("서버 설정을 저장했습니다", "ok");
      paintSettings();
    });
    $s("[data-s-edit]").addEventListener("click", () => {
      editingServer = true;
      $s<HTMLInputElement>("[data-s-url]").value = st?.server.url ?? "";
      $s<HTMLInputElement>("[data-s-version]").value = st?.server.version ?? "";
      paintSettings();
      $s<HTMLInputElement>("[data-s-url]").focus();
    });
    $s("[data-s-cancel]").addEventListener("click", () => {
      editingServer = false;
      $s<HTMLInputElement>("[data-s-token]").value = "";
      paintSettings();
    });
    $s("[data-s-folder-add]").addEventListener("click", async () => {
      const dir = await window.cursorTerm.pickDirectory({ title: "질문에 답할 프로젝트 폴더" });
      if (!dir || !st) return;
      if (st.prefs.answerFolders.some((f) => f.cwd === dir)) return showToast("이미 추가한 폴더입니다", "info");
      const ch = st.prefs.channels[0] ?? "back";
      void api.setPrefs({ answerFolders: [...st.prefs.answerFolders, { cwd: dir, channel: ch }] });
    });

    const paintSettings = () => {
      if (!st) return;
      const focused = document.activeElement;
      const name = $s<HTMLInputElement>("[data-s-name]");
      if (focused !== name) name.value = st.prefs.name;
      const prefix = $s<HTMLTextAreaElement>("[data-s-prefix]");
      if (focused !== prefix) prefix.value = st.prefs.prefix;
      $s<HTMLInputElement>("[data-s-notify]").checked = st.prefs.notify;
      $s<HTMLInputElement>("[data-s-badge]").checked = st.prefs.badge;
      $s<HTMLInputElement>("[data-s-hidden]").checked = st.prefs.hidden;
      const url = $s<HTMLInputElement>("[data-s-url]");
      const configured = st.server.source !== "none" && !!st.server.url && st.server.tokenSaved;
      const showForm = !configured || editingServer;
      if (focused !== url && !url.value) url.value = st.server.url ?? "";
      $s("[data-s-sum]").hidden = showForm;
      $s("[data-s-form]").hidden = !showForm;
      $s("[data-s-sumurl]").textContent = `${st.server.url ?? ""}${st.server.version ? ` · 버전 ${st.server.version}` : ""}`;
      $s("[data-s-cancel]").hidden = !configured;
      $s<HTMLInputElement>("[data-s-token]").placeholder = configured ? "바꿀 때만 넣으세요" : "";
      $s("[data-s-source]").textContent = st.server.source === "env" ? "— 환경변수 설정을 쓰는 중" : configured ? "" : "— 아직 설정 안 됨";
      $s("[data-s-chs]").innerHTML = CHANNELS.map((c) => `
        <button type="button" aria-pressed="${st!.prefs.channels.includes(c)}" class="ib-send-ch ib-send-ch-${c}${st!.prefs.channels.includes(c) ? " on" : ""}" data-c="${c}"><b><i class="ib-dot ib-dot-${c}"></i>${c}</b></button>`).join("");
      $s("[data-s-chs]").querySelectorAll<HTMLButtonElement>("[data-c]").forEach((b) => {
        b.onclick = () => {
          const c = b.dataset.c as Channel;
          const next = st!.prefs.channels.includes(c) ? st!.prefs.channels.filter((x) => x !== c) : [...st!.prefs.channels, c];
          void api.setPrefs({ channels: next });
        };
      });
      const folders = st.prefs.answerFolders;
      $s("[data-s-folders]").innerHTML = folders.length
        ? folders.map((f, i) => `<li>
            <span class="ib-set-folder" title="${esc(f.cwd)}">${esc(f.cwd.replace(/^\/Users\/[^/]+/, "~"))}</span>
            <select data-fi="${i}" aria-label="이 폴더가 답할 채널">${CHANNELS.map((c) => `<option value="${c}"${c === f.channel ? " selected" : ""}>${c}</option>`).join("")}</select>
            <button type="button" class="icon ghost" data-fdel="${i}" aria-label="이 폴더 빼기">${icons.close(12)}</button>
          </li>`).join("")
        : `<li class="ib-set-empty">아직 없습니다. 내 프로젝트 폴더를 추가하면 다른 팀 질문에 자동으로 답합니다.</li>`;
      $s("[data-s-folders]").querySelectorAll<HTMLSelectElement>("[data-fi]").forEach((sel) => {
        sel.onchange = () => {
          const next = folders.map((f, i) => (i === Number(sel.dataset.fi) ? { ...f, channel: sel.value as Channel } : f));
          void api.setPrefs({ answerFolders: next });
        };
      });
      $s("[data-s-folders]").querySelectorAll<HTMLButtonElement>("[data-fdel]").forEach((b) => {
        b.onclick = () => void api.setPrefs({ answerFolders: folders.filter((_, i) => i !== Number(b.dataset.fdel)) });
      });
      $s("[data-s-folder-note]").textContent = folders.length && st.conn === "hidden" ? "숨김 중에는 질문을 받지 못합니다" : folders.length ? "읽기 도구(Read·Grep·Glob)만 쓰고 파일은 고치지 않습니다" : "";
      const c = st.conn;
      const cls = c === "online" ? "ok" : c === "connecting" ? "warn" : c === "unconfigured" || c === "hidden" ? "off" : "err";
      const head = c === "hidden" ? "숨김" : c === "online" ? "연결됨" : c === "connecting" ? "연결하는 중…" : c === "unconfigured" ? "서버 설정 필요" : c === "error" ? "연결 안 됨" : "연결 끊김";
      const sub = c === "hidden" ? `다른 사람에게 안 보입니다 · 1분마다 확인${st.checkedAt ? ` · 마지막 확인 ${ago(st.checkedAt)}` : ""}` : c === "online" ? `접속 ${st.presence.length}명${st.checkedAt ? ` · 마지막 확인 ${ago(st.checkedAt)}` : ""}`
        : c === "error" ? (st.connError === "토큰이 맞지 않습니다" ? "아래 토큰을 다시 넣어 주세요" : `${st.connError ?? ""} · 사내망·VPN 을 켜면 저절로 다시 붙습니다`)
          : c === "unconfigured" ? "아래에 서버 주소와 토큰을 넣어 주세요" : c === "offline" ? "사내망·VPN 을 켜면 저절로 다시 붙습니다" : "";
      $s("[data-s-conn]").className = `ib-set-conn ib-set-conn-${cls}`;
      $s("[data-s-conn]").innerHTML = `<i class="ib-dot ib-dot-${cls}"></i><div><b>${head}</b><small>${esc(sub)}</small></div>`;
    };
    settingsRenderers.push(paintSettings);
    paintSettings();
  }

  return {
    setActive(on) {
      active = on;
      setOpen(open);
      if (on) {
        renderStage();
        void loadSessions();
        if (st && Date.now() - st.checkedAt > 60_000) void api.refresh();
      }
    },
    openSend,
    mountSettings,
    find: openFind,
    configured: () => Boolean(st && st.conn !== "unconfigured" && st.conn !== "hidden"),
    refreshLinked() {
      const host = stageEl.querySelector<HTMLElement>("[data-ib-linked]");
      if (host && selId) host.innerHTML = linkedHtml(selId);
    },
    async dropOnCard(entryId, cardId, run) {
      opts.stageHost.classList.remove("is-dnd");
      const e = st?.entries.find((x) => x.id === entryId);
      if (e?.unread) void api.markRead(e.id);
      await deliverTo(entryId, cardId, run);
    },
  };
}
