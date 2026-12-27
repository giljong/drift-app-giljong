// 업데이트 바: 새 버전이 있으면 창 위쪽에 얇은 바로 알린다. 받기를 누르면 뒤에서 받고(작업은 계속),
// 다 받으면 재시작 버튼. 바는 작업을 가리지 않고, 변경 내용은 펼쳐서 본다.
import { askFsConfirm } from "./files-tree.js";
import { icons } from "./icons.js";
import { t } from "./i18n.js";

export type UpdateInfo = {
  version: string;
  currentVersion: string;
  releaseName?: string | null;
  releaseNotes?: string | null;
};

export type UpdatePhase = "idle" | "available" | "downloading" | "ready" | "error";

export type UpdateBarState = {
  phase: UpdatePhase;
  version: string;
  percent: number;
  error: string;
};

type UpdaterApi = {
  downloadUpdate: () => Promise<{ ok: true } | { ok: false; reason: string; message?: string }>;
  installUpdate: (anyway?: boolean) => Promise<{ ok: true } | { ok: false; reason: string; message?: string }>;
  onUpdateAvailable: (cb: (p: UpdateInfo) => void) => () => void;
  onUpdateProgress: (cb: (p: { percent: number }) => void) => () => void;
  onUpdateDownloaded: (cb: (p: { version: string; currentVersion: string }) => void) => () => void;
  onUpdateError: (cb: (p: { message: string }) => void) => () => void;
};

export type UpdateBar = {
  /** 새 버전을 바로 알린다(받지는 않음). shown = 이번에 닫았던 버전이어도 다시 보인다 */
  start: (info: UpdateInfo, opts?: { shown?: boolean }) => void;
  /** 받기 시작 (사용자가 눌렀을 때) */
  download: () => void;
  /** 받아 둔 버전으로 재시작 */
  install: () => void;
  /** 숨겨 둔 바를 다시 보인다 */
  show: () => void;
  state: () => UpdateBarState;
};

export function plainReleaseNotes(raw: string | null | undefined): string {
  return (raw ?? "")
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\/\s*p\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .filter((line) => !/^\s*Co-authored-by:/i.test(line))
    .join("\n")
    .trim();
}

export function mountUpdateBar(opts: {
  host: HTMLElement;
  api: UpdaterApi;
  onChange: (s: UpdateBarState) => void;
}): UpdateBar {
  const { api } = opts;
  let st: UpdateBarState = { phase: "idle", version: "", percent: 0, error: "" };
  let notes = "";
  let visible = false;
  let expanded = false;
  /** 이번 실행에서 ×로 닫은 버전: 주기 확인 때 다시 띄우지 않는다 */
  let closedVersion = "";

  const bar = document.createElement("div");
  bar.className = "update-bar";
  bar.setAttribute("role", "status");
  bar.hidden = true;
  bar.innerHTML = `
    <div class="ub-row">
      <img class="ub-logo" src="./brand/logo-splash.png" alt="Drift" width="68" height="20" draggable="false" />
      <span class="ub-text" data-ub-text></span>
      <button type="button" class="ub-notes-btn" data-ub-notes aria-expanded="false"><span data-ub-notes-label></span>${icons.chevronDown(12)}</button>
      <button type="button" class="ub-go" data-ub-go></button>
      <button type="button" class="icon ghost ub-close" data-ub-close aria-label="${t("update.close")}" title="${t("update.close")}">${icons.close(13)}</button>
    </div>
    <div class="ub-notes" data-ub-notes-body hidden><pre></pre></div>
    <i class="ub-progress" aria-hidden="true"></i>`;
  opts.host.append(bar);
  const $ = <T extends HTMLElement>(sel: string) => bar.querySelector(sel) as T;
  const textEl = $("[data-ub-text]");
  const notesBtn = $<HTMLButtonElement>("[data-ub-notes]");
  const notesBody = $("[data-ub-notes-body]");
  const goBtn = $<HTMLButtonElement>("[data-ub-go]");
  const progress = $("i.ub-progress");

  function set(next: Partial<UpdateBarState>) {
    st = { ...st, ...next };
    render();
    opts.onChange(st);
  }

  function render() {
    bar.hidden = !(visible && st.phase !== "idle");
    bar.classList.toggle("is-error", st.phase === "error");
    const sub = st.phase === "error" ? st.error
      : st.phase === "downloading" ? t("update.downloading", { percent: String(st.percent) })
        : st.phase === "ready" ? t("update.barReady") : t("update.barAvailable");
    textEl.innerHTML = `<b></b><small></small>`;
    (textEl.querySelector("b") as HTMLElement).textContent = st.phase === "error" ? t("update.barFailed") : st.version;
    (textEl.querySelector("small") as HTMLElement).textContent = sub;
    notesBtn.hidden = !notes || st.phase === "error";
    (notesBtn.querySelector("[data-ub-notes-label]") as HTMLElement).textContent = t("update.notes");
    notesBtn.setAttribute("aria-expanded", String(expanded));
    bar.classList.toggle("is-expanded", expanded && !notesBtn.hidden);
    notesBody.hidden = !(expanded && !notesBtn.hidden);
    goBtn.hidden = st.phase === "downloading";
    goBtn.textContent = st.phase === "error" ? t("update.retry")
      : st.phase === "ready" ? t("update.restart") : t("update.download");
    progress.style.width = st.phase === "downloading" ? `${st.percent}%` : "0";
  }

  /** 사용자가 받기를 눌렀을 때만 받는다. 받는 동안 다른 일을 해도 되고, 바를 닫아도 계속 받는다 */
  async function download() {
    if (st.phase === "downloading" || st.phase === "ready") return;
    set({ phase: "downloading", percent: 0, error: "" });
    const r = await api.downloadUpdate();
    // 기다리는 사이 다 받았다는 알림이 먼저 왔을 수 있다
    if (!r.ok && (st.phase as UpdatePhase) !== "ready") {
      visible = true;
      set({ phase: "error", error: r.message ?? r.reason });
    }
  }

  /** 새 버전을 알린다(받지는 않음). shown = 사용자가 직접 확인함 → 닫았던 버전도 다시 보인다 */
  function start(info: UpdateInfo, o?: { shown?: boolean }) {
    const sameVersion = st.version === info.version;
    const n = plainReleaseNotes(info.releaseNotes);
    if (n) notes = n;
    else if (!sameVersion) notes = "";
    ($("pre") as HTMLElement).textContent = notes;
    if (o?.shown || closedVersion !== info.version) visible = true;
    if (sameVersion && (st.phase === "downloading" || st.phase === "ready")) { render(); return; }
    set({ phase: "available", version: info.version, percent: 0, error: "" });
  }

  async function install() {
    if (st.phase !== "ready") return;
    goBtn.disabled = true;
    let r = await api.installUpdate();
    if (!r.ok && r.reason === "busy") {
      // The version stays ready: it is installed later with the same button, or when the app is closed.
      if (!(await askFsConfirm({ title: t("update.busyTitle", { n: r.message ?? "" }), body: t("update.busyBody"), okLabel: t("update.restart"), cancelLabel: t("update.later") }))) { goBtn.disabled = false; return; }
      r = await api.installUpdate(true);
    }
    goBtn.disabled = false;
    if (!r.ok) {
      visible = true;
      set({ phase: "error", error: r.message ?? r.reason });
    }
  }

  notesBtn.onclick = () => { expanded = !expanded; render(); };
  goBtn.onclick = () => {
    if (st.phase === "ready") void install();
    else void download();
  };
  $("[data-ub-close]").onclick = () => { visible = false; expanded = false; closedVersion = st.version; render(); };

  api.onUpdateAvailable((p) => start(p));
  api.onUpdateProgress((p) => {
    if (st.phase !== "downloading") return;
    set({ percent: Math.max(0, Math.min(100, Math.round(p.percent))) });
  });
  api.onUpdateDownloaded((p) => {
    // 다 받으면 받는 중에 바를 닫았더라도 한 번은 알린다
    if (st.phase !== "ready" || st.version !== p.version) visible = true;
    set({ phase: "ready", version: p.version, percent: 100, error: "" });
  });
  api.onUpdateError((p) => {
    // 확인 실패(오프라인 등)는 무시하고, 받는 중에 난 오류만 다룬다
    if (st.phase !== "downloading") return;
    visible = true;
    set({ phase: "error", error: p.message });
  });

  render();
  return {
    start,
    download: () => void download(),
    install: () => void install(),
    show: () => { visible = true; render(); },
    state: () => st,
  };
}
